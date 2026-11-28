import test from "node:test";
import assert from "node:assert/strict";
import { hotelGatewayProblem, hotelGatewayReady } from "../services/paymentGatewayService.js";

const KEYS = ["KHALTI_ENV", "SERVER_URL", "CLIENT_URL", "PAYMENT_SERVER_URL", "PAYMENT_CLIENT_URL"];
const withEnv = (vars, fn) => {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vars);
  try { fn(); } finally {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
};

test("hotel admins are told which server setting keeps a gateway off", () => {
  withEnv({}, () => {
    assert.match(hotelGatewayProblem("khalti"), /KHALTI_ENV/);
    assert.equal(hotelGatewayReady("khalti"), false);
  });
  withEnv({ KHALTI_ENV: "sandbox" }, () => {
    assert.match(hotelGatewayProblem("khalti"), /SERVER_URL \/ CLIENT_URL/);
  });
  withEnv({ KHALTI_ENV: "production", SERVER_URL: "http://api.example.com", CLIENT_URL: "https://app.example.com" }, () => {
    assert.match(hotelGatewayProblem("khalti"), /not https/);
  });
  withEnv({ KHALTI_ENV: "sandbox", SERVER_URL: "https://stayhaven-pey7.onrender.com/", CLIENT_URL: "https://stay-haven-eight.vercel.app,https://other.app" }, () => {
    assert.equal(hotelGatewayProblem("khalti"), null);
    assert.equal(hotelGatewayReady("khalti"), true);
  });
});
