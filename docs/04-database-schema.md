# 4. Database Schema

Database: SQLite (Prisma 7.10.1 + `@prisma/adapter-better-sqlite3`). PostgreSQL is a supported
future migration, not the initial target.

## 4.1 Prisma 7 setup

Prisma 7 requires a driver adapter and an explicit generated-client output. The API is ESM
(NestJS 12 with `"type": "module"` and NodeNext resolution), so the generator uses
`moduleFormat = "esm"` and generated imports keep `.js` specifiers.

`apps/api/prisma.config.ts`:

```ts
import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
```

`apps/api/src/prisma/prisma.service.ts` (essentials):

```ts
import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client.js";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService) {
    const adapter = new PrismaBetterSqlite3({
      url: config.getOrThrow<string>("DATABASE_URL"),
    });
    super({ adapter });
  }
  // onModuleInit executes WAL/busy_timeout/foreign_keys PRAGMAs, then $connect
  // onModuleDestroy calls $disconnect
}
```

`DATABASE_URL` is absolute and forward-slashed in `apps/api/.env`:

```
DATABASE_URL=file:D:/wamp64/www/marble-studio/storage/db/marble.db
```

Commands run from `apps/api`: `pnpm prisma migrate dev`, `pnpm prisma generate`,
`pnpm prisma studio`.

## 4.2 Design constraints for SQLite

Prisma 7 supports SQLite, but the schema avoids database-level enums and native JSON so the
same models migrate cleanly to PostgreSQL later:

- Status/type fields are `String`; allowed values live in Zod/TS enums in `shared-types` and
  are validated at every write.
- Configuration documents (`configJson`, `appearanceJson`, `metadataJson`, `resultJson`) are
  `String` containing canonical JSON, parsed and validated with Zod.
- 64-bit race seeds are stored as hex `String` to avoid JavaScript number precision loss.
- Byte counts are `Int` (single files stay below 2 GB on this machine); checksums are hex
  `String`.
- Files live under `storage/`; the database stores relative paths, never blobs.

PostgreSQL migration path: change `provider`, add `Json`/`jsonb` columns for config documents,
convert status/type fields to native enums (or keep strings), switch to
`@prisma/adapter-pg`, and migrate data with a scripted export/import. No application logic
depends on SQLite-specific SQL beyond startup PRAGMAs.

## 4.3 Schema (`apps/api/prisma/schema.prisma`)

```prisma
generator client {
  provider     = "prisma-client"
  output       = "../src/generated/prisma"
  moduleFormat = "esm"
  runtime      = "nodejs"
}

datasource db {
  provider = "sqlite"
}

model Project {
  id          String   @id @default(cuid())
  name        String
  description String   @default("")
  status      String   @default("ACTIVE") // DRAFT | ACTIVE | ARCHIVED
  configJson  String   @default("{}")
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  races       Race[]
  tracks      Track[]
  thumbnails  Thumbnail[]
  mediaAssets MediaAsset[]

  @@index([status])
  @@index([updatedAt])
}

model Race {
  id                String   @id @default(cuid())
  projectId         String
  trackId           String?
  name              String
  description       String   @default("")
  raceType          String   @default("LAST_STANDING")
  status            String   @default("DRAFT") // DRAFT | READY | SIMULATING | COMPLETED | ARCHIVED
  participantCount  Int      @default(0)
  seed              String
  simulationVersion String   @default("1.0.0")
  configVersion     Int      @default(1)
  configJson        String
  configHash        String
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt

  project        Project           @relation(fields: [projectId], references: [id], onDelete: Cascade)
  track          Track?            @relation(fields: [trackId], references: [id], onDelete: SetNull)
  participants   RaceParticipant[]
  simulationRuns SimulationRun[]
  renderJobs     RenderJob[]
  thumbnails     Thumbnail[]
  videoExports   VideoExport[]

  @@index([projectId])
  @@index([projectId, status])
}

model Track {
  id            String   @id @default(cuid())
  projectId     String
  name          String
  description   String   @default("")
  configVersion Int      @default(1)
  configJson    String
  configHash    String
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  project Project @relation(fields: [projectId], references: [id], onDelete: Cascade)
  races   Race[]

  @@index([projectId])
}

model Obstacle {
  id                String   @id @default(cuid())
  key               String   @unique
  name              String
  category          String
  colliderType      String
  difficulty        Int      @default(1)
  defaultConfigJson String   @default("{}")
  isBuiltIn         Boolean  @default(false)
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt

  @@index([category])
}

model RaceParticipant {
  id                String  @id @default(cuid())
  raceId            String
  countryCode       String
  displayName       String
  seedIndex         Int
  marbleSize        Float   @default(0.2)
  marbleMass        Float   @default(1.0)
  colorPrimary      String
  colorSecondary    String?
  appearanceJson    String  @default("{}")
  startPositionJson String  @default("{}")
  placement         Int?
  eliminatedTick    Int?
  isWinner          Boolean @default(false)

  race Race @relation(fields: [raceId], references: [id], onDelete: Cascade)

  @@unique([raceId, seedIndex])
  @@index([raceId, placement])
  @@index([countryCode])
}

model SimulationRun {
  id                String    @id @default(cuid())
  raceId            String
  status            String    @default("QUEUED") // QUEUED | RUNNING | COMPLETED | FAILED
  seed              String
  simulationVersion String
  configHash        String
  fixedTimestep     Float     @default(0.0166666667)
  frameCount        Int?
  durationTicks     Int?
  tracePath         String?
  eventsPath        String?
  traceBytes        Int?
  traceChecksum     String?
  resultJson        String?
  errorMessage      String?
  startedAt         DateTime?
  finishedAt        DateTime?
  createdAt         DateTime  @default(now())

  race       Race        @relation(fields: [raceId], references: [id], onDelete: Cascade)
  renderJobs RenderJob[]
  heats      SimulationHeat[]

  @@index([raceId, createdAt])
  @@index([status])
}

/// One executed heat of a multi-round or tournament series. Single-heat modes
/// also store their only heat here so the run history is uniform.
model SimulationHeat {
  id                         String   @id @default(cuid())
  runId                      String
  round                      Int
  heatIndex                  Int
  bye                        Boolean  @default(false)
  status                     String   @default("COMPLETED")
  participantIdsJson         String
  advancedParticipantIdsJson String
  startTick                  Int
  endTick                    Int
  countdownTicks             Int      @default(0)
  resultJson                 String
  createdAt                  DateTime @default(now())

  run SimulationRun @relation(fields: [runId], references: [id], onDelete: Cascade)

  @@unique([runId, round, heatIndex])
  @@index([runId])
}

model RenderJob {
  id                 String    @id @default(cuid())
  raceId             String
  simulationRunId    String?
  type               String    @default("LONG_FORM") // LONG_FORM | SHORTS
  preset             String    @default("STANDARD")  // DRAFT | STANDARD | FINAL
  width              Int
  height             Int
  fps                Int
  status             String    @default("QUEUED")    // QUEUED | PREPARING | RENDERING | MUXING | COMPLETED | CANCELLING | CANCELLED | FAILED
  stage              String?
  progress           Float     @default(0)
  priority           Int       @default(0)
  attempt            Int       @default(0)
  maxAttempts        Int       @default(3)
  workerId           String?
  pageTokenHash      String?
  pageTokenExpiresAt DateTime?
  logsPath           String?
  outputPath         String?
  errorMessage       String?
  queuedAt           DateTime  @default(now())
  startedAt          DateTime?
  heartbeatAt        DateTime?
  finishedAt         DateTime?

  race          Race           @relation(fields: [raceId], references: [id], onDelete: Cascade)
  simulationRun SimulationRun? @relation(fields: [simulationRunId], references: [id], onDelete: SetNull)
  export        VideoExport?

  @@index([status, queuedAt])
  @@index([raceId, queuedAt])
}

model MediaAsset {
  id           String   @id @default(cuid())
  projectId    String?
  type         String   // FLAG | MODEL | ENVIRONMENT | AUDIO_MUSIC | AUDIO_SFX | TEXTURE | FONT | THUMBNAIL_BG
  name         String
  relativePath String   @unique
  mimeType     String
  bytes        Int
  checksum     String
  license      String?
  metadataJson String   @default("{}")
  createdAt    DateTime @default(now())

  project Project? @relation(fields: [projectId], references: [id], onDelete: SetNull)

  @@index([type])
  @@index([projectId])
}

model Thumbnail {
  id             String    @id @default(cuid())
  projectId      String
  raceId         String?
  name           String
  width          Int       @default(1280)
  height         Int       @default(720)
  configVersion  Int       @default(1)
  configJson     String
  configHash     String    @default("")
  previewPath    String?
  exportPath     String?
  exportFormat   String?
  exportBytes    Int?
  exportChecksum String?
  exportedAt     DateTime?
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  project  Project         @relation(fields: [projectId], references: [id], onDelete: Cascade)
  race     Race?           @relation(fields: [raceId], references: [id], onDelete: SetNull)
  uploads  YouTubeUpload[]

  @@index([projectId])
}

model VideoExport {
  id           String   @id @default(cuid())
  renderJobId  String   @unique
  raceId       String
  relativePath String
  format       String   @default("mp4")
  width        Int
  height       Int
  fps          Int
  durationSec  Float
  bytes        Int
  checksum     String
  createdAt    DateTime @default(now())

  renderJob RenderJob  @relation(fields: [renderJobId], references: [id], onDelete: Cascade)
  race      Race       @relation(fields: [raceId], references: [id], onDelete: Cascade)
  uploads   YouTubeUpload[]

  @@index([raceId, createdAt])
}

model YouTubeAccount {
  id              String   @id @default(cuid())
  channelId       String   @unique
  channelTitle    String
  avatarUrl       String?
  accessTokenEnc  String
  refreshTokenEnc String
  tokenExpiresAt  DateTime
  scopes          String
  status          String   @default("CONNECTED") // CONNECTED | REAUTH_REQUIRED | REVOKED
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  uploads YouTubeUpload[]
}

model YouTubeUpload {
  id             String    @id @default(cuid())
  videoExportId  String?
  accountId      String
  thumbnailId    String?
  youtubeVideoId String?
  status         String    @default("DRAFT") // DRAFT | AWAITING_APPROVAL | UPLOADING | PROCESSING | PUBLISHED | SCHEDULED | FAILED | CANCELLED
  title          String
  description    String    @default("")
  tagsJson       String    @default("[]")
  categoryId     String    @default("24")
  playlistId     String?
  privacyStatus  String    @default("private")
  publishAt      DateTime?
  progress       Float     @default(0)
  errorMessage   String?
  approvedAt     DateTime?
  uploadedAt     DateTime?
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  videoExport VideoExport?   @relation(fields: [videoExportId], references: [id], onDelete: SetNull)
  account     YouTubeAccount @relation(fields: [accountId], references: [id], onDelete: Cascade)
  thumbnail   Thumbnail?     @relation(fields: [thumbnailId], references: [id], onDelete: SetNull)

  @@index([status, createdAt])
  @@index([accountId])
  @@index([thumbnailId])
}
```

## 4.4 Relationship summary

| Relation | Cardinality | Rule |
| --- | --- | --- |
| Project → Race | 1:N | Cascade delete |
| Project → Track | 1:N | Cascade delete |
| Race → RaceParticipant | 1:N | Cascade delete; unique `seedIndex` |
| Track → Race | 1:N | Optional; `SetNull` on track delete |
| Race → SimulationRun | 1:N | Cascade delete |
| SimulationRun → SimulationHeat | 1:N | Cascade delete; unique `(runId, round, heatIndex)` |
| SimulationRun → RenderJob | 1:N | `SetNull` if a run is removed |
| RenderJob → VideoExport | 1:1 | Mandatory for completed jobs; cascade |
| VideoExport → YouTubeUpload | 1:N | `SetNull` to keep upload history |
| YouTubeAccount → YouTubeUpload | 1:N | Cascade |
| Project → Thumbnail | 1:N | Cascade |
| Thumbnail → YouTubeUpload | 1:N | `SetNull` to keep upload history |
| MediaAsset → Project | N:1 optional | `SetNull`; assets can be global |

`Obstacle` is a **component library**, not a placed instance. Placed obstacles live inside
`Track.configJson` with their library key and parameters, so a track remains one versioned
document and can be edited without rewriting rows.

## 4.5 Configuration documents

`Race.configJson` (RaceConfig V1, abbreviated):

```json
{
  "version": 1,
  "raceType": "LAST_STANDING",
  "randomSeed": "8f14e45fceea167a",
  "participants": [
    {
      "countryCode": "JP",
      "displayName": "Japan",
      "seedIndex": 0,
      "marbleSize": 0.2,
      "marbleMass": 1,
      "colorPrimary": "#ffffff",
      "colorSecondary": "#bc002d",
      "material": "glossy"
    }
  ],
  "physics": {
    "gravity": -9.81,
    "fixedTimestep": 0.0166666667,
    "friction": 0.35,
    "restitution": 0.35,
    "linearDamping": 0.05,
    "angularDamping": 0.1
  },
  "rules": {
    "elimination": { "mode": "FALL_BELOW_Y", "value": -5 },
    "rounds": 1,
    "maxDurationSec": 600
  },
  "startFormation": "GRID"
}
```

`PUT /api/races/:raceId/participants` rewrites `version`, `raceType`, `randomSeed` and
`participants` (including `displayName`, `colorSecondary` and `material`) and preserves other
top-level keys such as `physics`, `rules` and `startFormation`. Spawn positions are not written
into this document; `RaceParticipant.startPositionJson` stays empty until race setup.

`Track.configJson` (TrackConfig V1) contains environment key, dimensions, track segments and
obstacle instances; `Thumbnail.configJson` contains a layer list. Each schema is defined once
with Zod in `shared-types` and imported by web, API and worker.

Versioning rules:

- A saved document always carries `version`.
- Readers run migrations (`migrateRaceConfigV1ToV2`, …) in memory before validation.
- Unknown newer versions are rejected with a clear error; older versions are never
  overwritten silently.
- `configHash` is computed from the migrated, canonical document.

## 4.6 Determinism record

`SimulationRun` stores everything needed to reproduce and audit a race:
`seed`, `simulationVersion`, `configHash`, `fixedTimestep`, trace path/checksum and final
results. Reproduction constraints are: same OS/architecture, same Rapier build, same
simulation version, no multithreaded physics, deterministic construction order, and no
`Math.random()` outside the seeded PRNG. The renderer depends only on the trace, so video
output is insulated from physics-platform differences.

## 4.7 Migration policy

- `prisma migrate dev --name <change>` during development; migration folders are committed.
- `prisma migrate deploy` for any packaged/build environment.
- Destructive column changes require a backup of `storage/db/marble.db` and a note in the
  phase log.
- Seeders (`apps/api/prisma/seed.ts`) create only built-in obstacle records and optional demo
  data; never fake projects or metrics.
- A backup script copies the database with `VACUUM INTO` before migrations in Phase 11.
