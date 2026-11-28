import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  output: "standalone",
  // Subcaminho publico (ex.: `/unooriagpt` atras do LB de entreredes-dev). Fixado
  // no build: o LB nao reescreve o caminho, entao a app precisa nascer sabendo dele.
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || "",
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
