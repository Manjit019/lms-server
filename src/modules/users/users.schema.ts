import {z} from "zod";

export const publicUserSchema = z.object({
    id : z.string().uuid(),
    email : z.string(),
    name : z.string(),
    status : z.enum(['ACTIVE','SUSPENDED']),
    createdAt : z.string()
});

export type PublicUser = z.infer<typeof publicUserSchema>;