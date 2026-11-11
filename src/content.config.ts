import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const posts = defineCollection({
  loader: glob({ base: "src/content/posts", pattern: "*.yaml" }),
  schema: z.object({
    date: z.coerce.date(),
    caption: z.string().optional(),
    url: z.url().optional(),
    tags: z.array(z.string()).default([]),
    media: z.array(z.string()).nonempty(),
  }),
});

export const collections = { posts };
