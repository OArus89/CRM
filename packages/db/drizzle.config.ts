// drizzle-kit: it generates the migrations in migrations/ from src/schema.ts (see that file).
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/schema.ts',
  out: './migrations',
});
