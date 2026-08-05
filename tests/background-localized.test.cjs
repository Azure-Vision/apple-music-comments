"use strict";

const assert = require("node:assert/strict");

let messageListener;
global.chrome = {
  runtime: {
    onMessage: {
      addListener(listener) {
        messageListener = listener;
      }
    }
  }
};

require("../background.js");

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("background response timed out")), 10000);
    const keepChannelOpen = messageListener(message, {}, (response) => {
      clearTimeout(timeout);
      resolve(response);
    });
    assert.equal(keepChannelOpen, true);
  });
}

(async () => {
  const response = await sendMessage({ type: "apple.localized", trackId: "1670585780" });
  assert.equal(response.ok, true);
  assert.ok(response.titleAliases.some((title) => title.includes("我不曾忘记")));
  assert.ok(response.artistAliases.includes("花玲"));
  process.stdout.write(`${JSON.stringify(response)}\n`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
