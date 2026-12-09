const test = require("node:test");
const assert = require("node:assert/strict");

const { CyberbossApp } = require("../src/core/app");

function createFixture() {
  const sent = [];
  let state = {
    enabled: true,
    activeNow: false,
    window: "02:00-08:59",
    timeZone: "Asia/Shanghai",
    updatedBy: "default",
  };
  const service = {
    getState() {
      return { ...state };
    },
    setEnabled(enabled, { updatedBy }) {
      state = { ...state, enabled, updatedBy };
      return { ...state };
    },
  };
  const appLike = {
    projectServices: { shuijian: service },
    currentChannel: {
      async sendText(payload) {
        sent.push(payload);
      },
    },
  };
  return { appLike, sent, service };
}

async function invoke(appLike, args) {
  await CyberbossApp.prototype.handleShuijianCommand.call(appLike, {
    senderId: "susu",
    contextToken: "ctx-1",
  }, { args });
}

test("/shuijian lets 苏苏 inspect and change the shared switch", async () => {
  const { appLike, sent, service } = createFixture();

  await invoke(appLike, "off");
  assert.equal(service.getState().enabled, false);
  assert.equal(service.getState().updatedBy, "susu_command");
  assert.match(sent[0].text, /水煎夜间开关：关/);
  assert.match(sent[0].text, /02:00–08:59/);

  await invoke(appLike, "on");
  assert.equal(service.getState().enabled, true);
  assert.match(sent[1].text, /水煎夜间开关：开/);

  await invoke(appLike, "");
  assert.match(sent[2].text, /水煎夜间开关：开/);
});

test("/shuijian rejects unknown subcommands", async () => {
  const { appLike, sent } = createFixture();
  await invoke(appLike, "later");
  assert.equal(sent[0].text, "💡 用法：/shuijian [on|off]");
});
