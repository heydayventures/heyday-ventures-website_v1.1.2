import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Content-Security-Policy: only this site plus the services the site really
 * uses may run code or receive data. Google Analytics (after consent),
 * reCAPTCHA (on forms) and Unsplash images (exhibition cards). Add a host
 * here before adding any new third-party script, image or iframe.
 * 'unsafe-inline' is needed for Next.js's inline bootstrap scripts without
 * nonces (nonces would make every page dynamic); dev adds eval and the HMR socket.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://www.googletagmanager.com https://www.google.com https://www.gstatic.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://images.unsplash.com https://*.google-analytics.com https://*.googletagmanager.com https://www.gstatic.com",
  "font-src 'self' data:",
  "media-src 'self'",
  `connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://www.google.com${isDev ? " ws: wss:" : ""}`,
  "frame-src https://www.google.com https://recaptcha.google.com",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const nextConfig: NextConfig = {
  // Mandatory for GoDaddy 512MB RAM — never run sharp image optimization in prod.
  images: {
    unoptimized: true,
  },
  poweredByHeader: false,
  // Lint runs in CI and `npm run check`; skipping it here keeps host builds short.
  eslint: {
    ignoreDuringBuilds: true,
  },
  async redirects() {
    return [
      {
        source: "/products/weather-sensors",
        destination: "/products/weather-monitoring-station",
        permanent: true,
      },
      {
        source: "/products/central-monitoring-system",
        destination: "/products/cms",
        permanent: true,
      },
      {
        source: "/products/energy-management-system",
        destination: "/products/ems",
        permanent: true,
      },
      // Discontinued December 2026 (product-visibility.ts): send old links to the nearest range.
      {
        source: "/products/sensors/ms-80m",
        destination: "/products/sensors?type=pyranometer",
        permanent: true,
      },
      {
        source: "/products/sensors/rs-mts009",
        destination: "/products/heysense#hs-module-temp",
        permanent: true,
      },
      {
        source: "/products/partner-devices",
        destination: "/products/field-instruments",
        permanent: true,
      },
      {
        source: "/products/sky-insight",
        destination: "/products/sky-forecast",
        permanent: true,
      },
    ];
  },
  async headers() {
    // Public media: let browsers and the CDN keep it. Hero media and posters carry a
    // ?v= cache key, so they can be cached for a year; other files revalidate weekly.
    const longCache = "public, max-age=31536000, immutable";
    const weekCache = "public, max-age=604800, stale-while-revalidate=86400";
    const cached = (source: string, value: string) => ({
      source,
      headers: [{ key: "Cache-Control", value }],
    });
    return [
      cached("/hero/:path*", longCache),
      cached("/fonts/:path*", longCache),
      cached("/products/:all*(webp|png|jpg|jpeg|svg)", weekCache),
      cached("/:dir(brand|clients|events|team|datasheets)/:path*", weekCache),
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
