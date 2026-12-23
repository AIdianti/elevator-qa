/**
 * 电梯问答社区 · 用户提交通道 Worker
 *
 * 功能：接收 /ask/（提问）与 /answer/（回答）页提交的内容
 *       → 在 GitHub 仓库创建 Issue → 管理员人工审核 → 审核通过后成文发布、关闭 Issue
 *
 * 内容安全红线：提问与回答一律管理员人工审核后发布，本 Worker 不自动发布任何内容。
 *
 * 部署步骤（详见《电梯问答网站-阶段二-提交通道部署.md》）：
 * 1. Cloudflare 控制台 → Workers 和 Pages → 创建 → Worker → 粘贴本文件 → 部署
 * 2. 设置 → 变量和机密 → 添加机密：GITHUB_TOKEN（GitHub 个人令牌，需 issues:write 权限）
 * 3. 若你的 GitHub 用户名不是 Aldianti，改下面的仓库名
 */

const REPO = 'AIdianti/elevator-qa'; // 你的GitHub用户名/elevator-qa

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export default {
  async fetch(request, env) {
    // 跨域预检
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS });
    }
    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS });
    }
    if (!env.GITHUB_TOKEN) {
      return new Response('服务器未配置 GITHUB_TOKEN', { status: 500, headers: CORS });
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return new Response('请求格式错误', { status: 400, headers: CORS });
    }

    // 蜜罐字段（隐藏字段被机器人填了就直接拒绝）
    if (String(body.company || '').trim()) {
      return Response.json({ ok: false, message: '提交失败，请重试' }, { headers: CORS });
    }

    const contact = String(body.contact || '').trim();
    const type = body.type === 'answer' ? 'answer' : 'question';
    const adminGuide =
      '> 管理员操作：人工审核内容 → 整理成文（`src/content/questions/xxx.md`）→ push 发布 → 关闭本 Issue';

    let issueTitle, issueBody;

    if (type === 'question') {
      const title = String(body.title || '').trim();
      const content = String(body.content || '').trim();
      if (title.length < 4 || title.length > 100) {
        return new Response('标题长度需 4-100 字', { status: 400, headers: CORS });
      }
      if (content.length < 10 || content.length > 5000) {
        return new Response('问题描述长度需 10-5000 字', { status: 400, headers: CORS });
      }
      issueTitle = '【提问】' + title;
      issueBody = [
        '## 用户问题',
        '',
        content,
        '',
        '---',
        '**联系人**：' + (contact || '未填写'),
        '**提交时间**：' + new Date().toISOString(),
        '',
        adminGuide,
      ].join('\n');
    } else {
      const questionTitle = String(body.questionTitle || '').trim();
      const questionUrl = String(body.questionUrl || '').trim();
      const name = String(body.name || '').trim();
      const cred = String(body.cred || '').trim();
      const content = String(body.content || '').trim();
      if (!questionTitle) {
        return new Response('请选择要回答的问题', { status: 400, headers: CORS });
      }
      if (name.length < 1 || name.length > 50) {
        return new Response('署名长度需 1-50 字', { status: 400, headers: CORS });
      }
      if (content.length < 10 || content.length > 5000) {
        return new Response('回答长度需 10-5000 字', { status: 400, headers: CORS });
      }
      issueTitle = '【回答】' + questionTitle + '（' + name + '）';
      issueBody = [
        '## 对应问题',
        '',
        questionUrl ? '[' + questionTitle + '](' + questionUrl + ')' : questionTitle,
        '',
        '## 用户回答',
        '',
        content,
        '',
        '---',
        '**署名**：' + name,
        cred ? '**资质/经历**：' + cred : null,
        '**联系人**：' + (contact || '未填写'),
        '**提交时间**：' + new Date().toISOString(),
        '',
        adminGuide,
      ]
        .filter(Boolean)
        .join('\n');
    }

    const res = await fetch('https://api.github.com/repos/' + REPO + '/issues', {
      method: 'POST',
      headers: {
        // GitHub API 强制要求 User-Agent，缺失会直接 403
        'User-Agent': 'elevator-qa-ask-worker',
        Authorization: 'Bearer ' + env.GITHUB_TOKEN,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: issueTitle,
        body: issueBody,
      }),
    });

    if (!res.ok) {
      return new Response('提交失败（' + res.status + '），请联系管理员', { status: 502, headers: CORS });
    }

    return Response.json(
      { ok: true, message: '提交成功！管理员审核后会整理成文发布' },
      { headers: CORS }
    );
  },
};
