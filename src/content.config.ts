import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

// 问答条目：src/content/questions/*.md
const questions = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/questions' }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    tags: z.array(z.string()).default([]),
    difficulty: z.enum(['基础', '进阶']).default('基础'),
    status: z.enum(['featured', 'normal']).default('normal'),
    askedBy: z.string().optional(),
    answeredBy: z.string().default('认证答主'),
    date: z.coerce.date(),
    related: z.array(z.string()).default([]),
  }),
});

// 知识库/资讯/案例：src/content/articles/*.md
const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    type: z.enum(['knowledge', 'news', 'case']),
    tags: z.array(z.string()).default([]),
    date: z.coerce.date(),
  }),
});

export const collections = { questions, articles };
