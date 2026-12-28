import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: z.object({
    title: z.string(),
    game: z.string(),
    category: z.enum(['Guide', 'Tutorial', 'Tips', 'Deep Dive']),
    difficulty: z.enum(['Beginner', 'Intermediate', 'Advanced']),
    readTime: z.number().int().min(1).max(40),
    excerpt: z.string(),
    cover: z.string().optional(),
    coverAlt: z.string().optional(),
    author: z.string().default('Respawn Weekly Staff'),
    publishedAt: z.coerce.date(),
    updatedAt: z.coerce.date().optional(),
    featured: z.boolean().default(false),
    editorsPick: z.boolean().default(false),
    tags: z.array(z.string()).default([]),
    quickTips: z.array(z.string()).min(1).max(6),
  }),
});

export const collections = { articles };
