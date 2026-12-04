/**
 * Puts the companion server on Render.
 *
 * Render's free plan is a real server on the internet for no money: 512 MB of memory
 * and 5 GB of traffic a month, which is roughly an hour of music.
 *
 * It needs two things from the person who owns the account:
 *
 *   - an API key, from Account Settings / API Keys
 *   - the repository to be public, or Render to be given access to it
 *
 * With the key in the environment this does the whole thing:
 *
 * ```sh
 * RENDER_API_KEY=your-key npm run web:deploy:render
 * ```
 *
 * It creates the service if it is not there yet, sets the environment, starts a deploy
 * and prints the address the server answers on.
 *
 * Two things it cannot do:
 *
 *   - choose the access key, which the caller sets in `ZUNO_ACCESS_KEY`
 *   - keep the disk. Render's free plan has no disk that survives a restart, so the
 *     signed-in session and the offline store have to be put back after a deploy.
 *     `npm run web:push-session` does the session.
 */

const API = "https://api.render.com/v1";

const apiKey = (process.env.RENDER_API_KEY ?? "").trim();
if (!apiKey) {
  console.error(
    "Which account? Set RENDER_API_KEY to an API key from Render's Account Settings:\n\n" +
      "  RENDER_API_KEY=your-key npm run web:deploy:render\n",
  );
  process.exit(1);
}

/** The key the server asks callers for. It is made here if it is not given. */
const accessKey =
  (process.env.ZUNO_ACCESS_KEY ?? "").trim() ||
  (await import("node:crypto")).randomBytes(24).toString("base64url");

/** The repository the service is built from. */
const repo = process.env.ZUNO_REPO ?? "https://github.com/swanikerjohnprince-droid/zuno-windows-build";

/** The name of the service. */
const name = process.env.ZUNO_RENDER_SERVICE ?? "zuno";

/** Calls the API and answers with the parsed body. */
async function call(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${apiKey}`,
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const detail = typeof body === "string" ? body : JSON.stringify(body);
    throw new Error(`Render answered ${response.status}: ${detail?.slice(0, 400)}`);
  }
  return body;
}

/** The workspace the service goes in. */
async function ownerId() {
  if (process.env.RENDER_OWNER_ID) return process.env.RENDER_OWNER_ID.trim();
  const owners = await call("/owners");
  const list = Array.isArray(owners) ? owners : [];
  if (list.length === 0) throw new Error("the account has no workspaces");
  if (list.length > 1) {
    console.log("The account has more than one workspace:");
    for (const owner of list) console.log(`  ${owner.id}  ${owner.name ?? ""}`);
    console.log("Set RENDER_OWNER_ID to the one to use.");
    process.exit(1);
  }
  return list[0].id;
}

/** The service, if it is already there. */
async function findService() {
  const services = await call("/services?limit=100");
  const list = Array.isArray(services) ? services : [];
  return list.find((service) => service.service?.name === name) ?? null;
}

async function main() {
  const owner = await ownerId();
  const existing = await findService();

  const definition = {
    type: "web",
    name,
    ownerId: owner,
    repo,
    runtime: "docker",
    plan: "free",
    branch: process.env.ZUNO_BRANCH ?? "main",
    dockerfilePath: "./Dockerfile",
    dockerContext: ".",
    autoDeployTrigger: "commit",
    healthCheckPath: "/__zuno/health",
  };

  let service;
  if (existing) {
    console.log(`The service "${name}" is already there — updating it.`);
    service = await call(`/services/${existing.id}`, {
      method: "PATCH",
      body: JSON.stringify(definition),
    });
  } else {
    console.log(`Creating the service "${name}".`);
    service = await call("/services", {
      method: "POST",
      body: JSON.stringify(definition),
    });
  }

  const serviceId = service.id ?? existing?.id;
  if (!serviceId) throw new Error("Render did not say which service it made");

  /*
   * The environment.
   *
   * The public address is only known once the service has one, so it is read back from
   * the service after the first deploy and set then.
   */
  const publicUrl = (process.env.ZUNO_PUBLIC_URL ?? "").replace(/\/+$/, "");
  const envVars = [
    { key: "ZUNO_HOST", value: "0.0.0.0" },
    { key: "ZUNO_PORT", value: "8787" },
    { key: "ZUNO_DATA_DIR", value: "/data" },
    { key: "ZUNO_ACCESS_KEY", value: accessKey },
    // Render's proxy sets these, and they are the only things that may set them.
    { key: "ZUNO_TRUST_PROXY", value: "1" },
    { key: "ZUNO_HEADLESS", value: "1" },
  ];
  if (publicUrl) envVars.push({ key: "ZUNO_PUBLIC_URL", value: publicUrl });

  await call(`/services/${serviceId}/env-vars`, {
    method: "PUT",
    body: JSON.stringify(envVars),
  });

  console.log("Starting a deploy…");
  await call(`/services/${serviceId}/deploys`, { method: "POST", body: "{}" });

  const address = service.serviceDetails?.webServiceUrl ?? service.service?.url ?? "";
  const live = (address || "https://zuno.onrender.com").replace(/\/+$/, "");

  console.log();
  console.log(`The server is on its way to ${live}`);
  console.log();
  console.log("The access key it asks for:");
  console.log(`  ${accessKey}`);
  console.log();
  console.log("Two things to do once it has started:");
  console.log(`  1. Put the address in the app's build:`);
  console.log(`       VITE_ZUNO_SERVER_URL=${live} \\`);
  console.log(`       VITE_ZUNO_SERVER_KEY=${accessKey} \\`);
  console.log(`       npm run web:build`);
  console.log();
  console.log("  2. Put the key in the service, so the server knows its own address:");
  console.log(`       ZUNO_PUBLIC_URL=${live}`);
  console.log(`       npm run web:deploy:render`);
  console.log();
  console.log("Or set both as GitHub secrets — ZUNO_SERVER_URL and ZUNO_SERVER_KEY — and");
  console.log("the three published hosts will pick them up on the next push.");
  console.log();
  console.log("The session goes over with:");
  console.log(`  ZUNO_SERVER=${live} ZUNO_ACCESS_KEY=${accessKey} npm run web:push-session`);
}

await main();
