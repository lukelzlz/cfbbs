const manifest = {
  name: "CFBBS",
  short_name: "CFBBS",
  description: "联邦化的现代论坛，安装到桌面即可随时浏览。",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#ffffff",
  theme_color: "#e56b42",
  lang: "zh-CN",
  icons: [
    {
      src: "/icons/icon-192.png",
      sizes: "192x192",
      type: "image/png",
      purpose: "any",
    },
    {
      src: "/icons/icon-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "any",
    },
    {
      src: "/icons/maskable-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ],
};

export function loader() {
  return new Response(JSON.stringify(manifest), {
    headers: {
      "content-type": "application/manifest+json",
    },
  });
}
