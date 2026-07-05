/** @type {import('next').NextConfig} */
const nextConfig = {
  // SWC (Rust) minifier — uses FAR less build memory than the JS Terser fallback.
  // (swcMinify:false forced Terser, which is what ballooned the build to ~20GB.)
  swcMinify: true,
  eslint: { ignoreDuringBuilds: true },
  typescript: { ignoreBuildErrors: true },
  productionBrowserSourceMaps: false,

  // The "Collecting build traces" step (@vercel/nft) hashes files and hits the
  // flaky webpack null-hash crash AFTER compilation already succeeded. Traces are
  // only needed for `output: 'standalone'` deployments; this app uses `next start`,
  // so disabling tracing removes that whole crash point with no runtime downside.
  outputFileTracing: false,

  experimental: {
    // Barrel-optimize heavy icon/emoji libs so webpack only pulls the icons
    // actually used, instead of the whole 1000+ set for each of the 29 importers.
    // This dramatically shrinks the module graph (and build memory).
    optimizePackageImports: ["lucide-react", "emoji-picker-react", "@radix-ui/react-icons"],
    // Required so Next.js doesn't crash when loading your background queue
    serverComponentsExternalPackages: ["bullmq", "ioredis"],
    cpus: 1,
    workerThreads: false,
    memoryBasedWorkersCount: false,
    // Allow larger uploads through Server Actions (Meta media: images 5MB,
    // video/audio 16MB, documents up to 100MB). Default is only 1MB, which made
    // any image >1MB fail with an undefined result during template creation.
    serverActions: {
      bodySizeLimit: "100mb"
    }
  }
};

export default nextConfig;
