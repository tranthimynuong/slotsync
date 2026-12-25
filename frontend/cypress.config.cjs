const { defineConfig } = require("cypress");
const os = require("node:os");
const path = require("node:path");

module.exports = defineConfig({
  video: false,
  screenshotsFolder: process.env.SLOTSYNC_EVIDENCE_DIR || path.join(os.tmpdir(), "slotsync-browser-evidence"),
  viewportWidth: 1440,
  viewportHeight: 1000,
  defaultCommandTimeout: 20000,
  requestTimeout: 30000,
  responseTimeout: 30000,
  pageLoadTimeout: 90000,
  expose: { apiUrl: process.env.CYPRESS_API_URL || "http://127.0.0.1:8000" },
  env: { testPassword: process.env.SLOTSYNC_TEST_PASSWORD },
  e2e: {
    baseUrl: process.env.CYPRESS_BASE_URL || "http://127.0.0.1:3000",
    specPattern: "cypress/e2e/**/*.cy.js",
    supportFile: false,
  },
});
