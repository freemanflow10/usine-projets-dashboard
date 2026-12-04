import assert from "node:assert/strict";
import { after, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({
  appType: "custom",
  logLevel: "silent",
  server: { middlewareMode: true, hmr: false },
});

after(async () => vite.close());

const { default: MissionPanel } = await vite.ssrLoadModule("/src/components/dashboard/MissionPanel.tsx");

function renderPanel(connection) {
  return renderToStaticMarkup(React.createElement(MissionPanel, {
    missions: [],
    connection,
    catalogGeneratedAt: null,
    missionDetails: {},
    logoutError: null,
    onAuthenticate: async () => true,
    onLogout: async () => {},
    onLoadDetail: async () => {},
  }));
}

test("renders Verrouiller offline without missions, and hides it when locked or mock", () => {
  const live = renderPanel("live");
  const offline = renderPanel("offline");
  const locked = renderPanel("locked");
  const mock = renderPanel("mock");

  assert.match(live, /<button[^>]*>[\s\S]*?Verrouiller[\s\S]*?<\/button>/);
  assert.match(offline, /<button[^>]*>[\s\S]*?Verrouiller[\s\S]*?<\/button>/);
  assert.doesNotMatch(locked, /Verrouiller/);
  assert.doesNotMatch(mock, /Verrouiller/);
});
