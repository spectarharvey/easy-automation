// // // ─────────────────────────────────────────────────────────────────────────────
// // // SAMPLE CRM FETCH (cron template / diagnostic)
// // //
// // // Mirrors the Postman request that hits Easy Gym Software:
// // //   POST https://app.geteasysoftware.com/strength_gym/automation/special_events.php
// // //   Content-Type: application/x-www-form-urlencoded
// // //   action, branch_id, token, date
// // //
// // // Run it:
// // //   node scripts/fetch-crm-sample.mjs
// // //   node scripts/fetch-crm-sample.mjs renewal_reminder 1 6b100318-b50c-4507-81c0-75c5038cae47 2026-06-29
// // //
// // // On SUCCESS it prints HTTP 200 + the parsed JSON.
// // // On FAILURE it prints the REAL underlying cause (e.g. ECONNRESET = the CRM's
// // // firewall is still blocking this server's IP — get it whitelisted on Hostinger).
// // // ─────────────────────────────────────────────────────────────────────────────

// // // ── Config (edit here, or pass as CLI args / env) ────────────────────────────
// // const BASE_URL = process.env.CRM_BASE_URL || "https://app.geteasysoftware.com/strength_gym";
// // const API_URL  = `${BASE_URL}/automation/special_events.php`;

// // const [, , argAction, argBranch, argToken, argDate] = process.argv;

// // const action   = argAction || process.env.CRM_ACTION   || "renewal_reminder";
// // const branchId = argBranch  || process.env.CRM_BRANCH   || "1";
// // const token    = argToken   || process.env.CRM_TOKEN    || "6b100318-b50c-4507-81c0-75c5038cae47";
// // const date     = argDate    || process.env.CRM_DATE     || "2026-06-29";

// // const TIMEOUT_MS = Number(process.env.CRM_TIMEOUT_MS) || 60000;

// // // ── Request ──────────────────────────────────────────────────────────────────
// // async function main() {
// //   const body = new URLSearchParams({ action, branch_id: branchId, token, date });

// //   console.log("→ POST", API_URL);
// //   console.log("  body:", Object.fromEntries(body));

// //   const controller = new AbortController();
// //   const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
// //   const startedAt = Date.now();

// //   try {
// //     const res = await fetch(API_URL, {
// //       method: "POST",
// //       headers: { "Content-Type": "application/x-www-form-urlencoded" },
// //       body,
// //       signal: controller.signal,
// //     });
// //     const ms = Date.now() - startedAt;
// //     const text = await res.text();

// //     console.log(`\n✅ HTTP ${res.status} ${res.statusText}  (${ms}ms)`);
// //     try {
// //       const json = JSON.parse(text);
// //       console.log(JSON.stringify(json, null, 2));
// //     } catch {
// //       console.log("⚠️ Non-JSON response (first 300 chars):");
// //       console.log(text.slice(0, 300));
// //     }
// //   } catch (err) {
// //     const ms = Date.now() - startedAt;
// //     console.log(`\n❌ Request FAILED  (${ms}ms)`);
// //     console.log("  message:", err.message);
// //     // Node's fetch hides the real reason inside .cause — surface it:
// //     if (err.cause) {
// //       console.log("  cause  :", err.cause.message || err.cause);
// //       if (err.cause.code) console.log("  code   :", err.cause.code);
// //     }
// //     if (err.name === "AbortError") console.log("  (timed out after", TIMEOUT_MS, "ms)");
// //     console.log(
// //       "\n  ECONNRESET / connection reset = the CRM's Hostinger firewall/fail2ban is\n" +
// //       "  blocking this server's IP. Ask Hostinger to whitelist it (fail2ban ignore list)."
// //     );
// //     process.exitCode = 1;
// //   } finally {
// //     clearTimeout(timer);
// //   }
// // }

// // main();
// const res = await fetch('https://app.geteasysoftware.com/strength_gym/automation/special_events.php', {
//   method: 'POST',
//   headers: {
//     'User-Agent': 'PostmanRuntime/7.39.0',
//     'Accept': '*/*',
//     'Accept-Encoding': 'gzip, deflate, br',
//     'Connection': 'keep-alive',
//     'Content-Type': 'application/x-www-form-urlencoded',
//   },
//   body: new URLSearchParams({
//     action: 'renewal_reminder',
//     branch_id: '1',
//     token: '6b100318-b50c-4507-81c0-75c5038cae47',
//     date: '2026-06-29',
//   }).toString(),
// });

import axios from 'axios';
import https from 'https';

const res = await axios.post(
  'https://app.geteasysoftware.com/strength_gym/automation/special_events.php',
  new URLSearchParams({
    action: 'renewal_reminder',
    branch_id: '1',
    token: '6b100318-b50c-4507-81c0-75c5038cae47',
    date: '2026-06-29',
  }).toString(),
  {
    headers: {
      'User-Agent': 'PostmanRuntime/7.39.0',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': '*/*',
    },
    httpsAgent: new https.Agent({ keepAlive: true }),
    timeout: 15000,
  }
);