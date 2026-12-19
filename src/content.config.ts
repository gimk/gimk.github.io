import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const blog = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/blog" }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    ogImage: z.string().optional(),
    draft: z.boolean().optional(),
    mobileURL: z.string().optional(),
    mobileLabel: z.string().optional(),
    qrcode: z.boolean().optional()
  }),
});

const work = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/work" }),
  schema: z.object({
    company: z.string(),
    role: z.string(),
    dateStart: z.coerce.date(),
    dateEnd: z.union([z.coerce.date(), z.string()]),
  }),
});

const projects = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/projects" }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    thumbnail: z.string(),
    ogImage: z.string().optional(),
    draft: z.boolean().optional(),
    demoURL: z.string().optional(),
    demoLabel: z.string().optional(),
    repoURL: z.string().optional(),
    repoLabel: z.string().optional(),
    repoPrivate: z.boolean().optional(),
    mobileURL: z.string().optional(),
    mobileLabel: z.string().optional(),
    qrcode: z.boolean().optional()
  }),
});

export const collections = { blog, work, projects };
