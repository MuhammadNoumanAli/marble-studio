import { startMockGoogle } from "../apps/api/test/lib/mock-google.js";

const port = Number(process.env.MOCK_GOOGLE_PORT ?? 4410);

async function main(): Promise<void> {
  const mock = await startMockGoogle({ port });
  console.log(`Mock Google server listening on ${mock.baseUrl}`);

  async function shutdown(): Promise<void> {
    await mock.close();
    process.exit(0);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
