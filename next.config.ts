import type { NextConfig } from "next";
const config: NextConfig = {
  serverExternalPackages: ["@huggingface/transformers", "pg", "pg-boss", "playwright-core"],
};
export default config;
