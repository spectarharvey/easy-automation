/** @type {import('next').NextConfig} */
const nextConfig = {
  // Disables Rust compiler to protect your RAM
  swcMinify: false,
  eslint: { ignoreDuringBuilds: true },
  typescript: { ignoreBuildErrors: true },
  productionBrowserSourceMaps: false,

  experimental: {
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
