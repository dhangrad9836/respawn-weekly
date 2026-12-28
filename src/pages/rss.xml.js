import rss from '@astrojs/rss';
import { getCollection } from 'astro:content';
import { SITE, url } from '../lib/site';

export async function GET(context) {
  const posts = (await getCollection('articles'))
    .filter((entry) => !entry.data.title.startsWith('DRAFT:'))
    .sort((a, b) => b.data.publishedAt.valueOf() - a.data.publishedAt.valueOf());

  return rss({
    title: SITE.name,
    description: SITE.description,
    site: new URL(url('/'), context.site ?? 'https://respawn-weekly.github.io').href,
    trailingSlash: true,
    customData: '<language>en-us</language>',
    items: posts.map((post) => ({
      title: post.data.title,
      description: post.data.excerpt,
      pubDate: post.data.publishedAt,
      link: url(`/guides/${post.id}/`),
      categories: [post.data.category, post.data.difficulty, ...post.data.tags],
    })),
  });
}
