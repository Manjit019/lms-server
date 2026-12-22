import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      LOG_LEVEL: "silent",
      RATE_LIMIT_ENABLED: "false",
      MAX_UPLOAD_MB: "1",
      JOBS_ENABLED: "false",
    },
  },
});
