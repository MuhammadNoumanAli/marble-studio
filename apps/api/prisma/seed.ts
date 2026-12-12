import "dotenv/config";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { BUILT_IN_OBSTACLES } from "./seed-data.js";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required to seed the database");
  }

  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }) });

  try {
    for (const obstacle of BUILT_IN_OBSTACLES) {
      const data = {
        name: obstacle.name,
        category: obstacle.category,
        colliderType: obstacle.colliderType,
        difficulty: obstacle.difficulty,
        defaultConfigJson: JSON.stringify(obstacle.defaultConfig),
        isBuiltIn: true,
      };

      await prisma.obstacle.upsert({
        where: { key: obstacle.key },
        update: data,
        create: { key: obstacle.key, ...data },
      });
    }

    const count = await prisma.obstacle.count({ where: { isBuiltIn: true } });
    console.log(`Seeded ${count} built-in obstacle definitions.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Seed failed:", error);
  process.exitCode = 1;
});
