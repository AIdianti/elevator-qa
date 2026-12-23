export const SITE_TITLE = '电梯问答社区';
export const SITE_DESCRIPTION =
  '电梯行业知识问答社区：维保、检验、法规、案例——认证答主解答电梯相关问题。';
// 部署后改为实际域名（如 https://xxx.pages.dev 或自定义域名）
export const SITE_URL = 'https://elevator-qa.pages.dev';

// 提问通道：部署好 Worker 后填入它的网址（见《阶段二部署文档》）。
// 留空时 /ask/ 页面显示"提问通道即将开放"。
export const ASK_URL = 'https://ask-elevator-qa.mycodemail-2c1.workers.dev';

// Giscus 评论配置（可选）
// 启用方法见 README 第七步：在 giscus.app 网站生成 4 个参数后填到这里。
// 不启用则保持空字符串，问答页会自动显示"评论功能即将开放"。
export const GISCUS = {
  repo: '', // 例如 'yourname/elevator-qa'
  repoId: '',
  category: 'Announcements',
  categoryId: '',
};
