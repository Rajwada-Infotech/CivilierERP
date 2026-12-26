const path = require("path");
const dotenv = require("dotenv");

const envPath = path.resolve(__dirname, "..", ".env");
const requiredKeys = ["DB_USER", "DB_PASSWORD", "DB_SERVER", "DB_NAME", "JWT_SECRET"];

let loaded = false;
let warnedPortalSecret = false;

function loadEnv() {
  if (!loaded) {
    if (process.env.NODE_ENV !== "production") {
      dotenv.config({ path: envPath, override: true });
    }
    loaded = true;
  }

  const missing = requiredKeys.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(", ")}. ` +
        "Add them to backend/.env for local development or provide them in the process environment.",
    );
  }

  // Customer-portal tokens fall back to JWT_SECRET when this is unset. A type check keeps the two kinds of token
  // apart, but a separate secret means a leak of one can't be used to sign the other. Not required: setting it
  // later signs every customer out once, which is fine; refusing to start would take the site down.
  if (process.env.NODE_ENV === "production" && !process.env.PORTAL_JWT_SECRET && !warnedPortalSecret) {
    warnedPortalSecret = true;
    console.warn("[env] PORTAL_JWT_SECRET is not set; customer-portal tokens are signed with JWT_SECRET.");
  }

  return process.env;
}

module.exports = { loadEnv, envPath };
