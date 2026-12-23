// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// site 请部署后改为你的实际域名（见 README 第五步）
export default defineConfig({
  site: 'https://elevator-qa.pages.dev',
  integrations: [sitemap()],
});
