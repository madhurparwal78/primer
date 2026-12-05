import type { NextConfig } from "next";
const config: NextConfig = {
  serverExternalPackages: ["@huggingface/transformers", "pg", "pg-boss"],
};
export default config;
