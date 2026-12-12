import {
  defaultMarbleColors,
  type MarbleMaterial,
  type RaceParticipantInput,
} from "@marble-studio/shared-types";
import type { RaceParticipantRecord } from "@/lib/types";

/**
 * The designer edits a full snapshot of the participant list. A draft keeps
 * only the fields the API accepts; `displayName` is carried through so saving
 * never replaces a custom label with the country name.
 */
export interface DraftParticipant {
  countryCode: string;
  displayName?: string;
  colorPrimary: string;
  colorSecondary: string;
  marbleSize: number;
  marbleMass: number;
  material: MarbleMaterial;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: string): boolean {
  return HEX_COLOR.test(value);
}

export function createDraft(countryCode: string): DraftParticipant {
  const colors = defaultMarbleColors(countryCode);
  return {
    countryCode,
    colorPrimary: colors.primary,
    colorSecondary: colors.secondary,
    marbleSize: 0.2,
    marbleMass: 1,
    material: "glass",
  };
}

export function draftFromRecord(record: RaceParticipantRecord): DraftParticipant {
  const colors = defaultMarbleColors(record.countryCode);
  return {
    countryCode: record.countryCode,
    displayName: record.displayName,
    colorPrimary: record.colorPrimary,
    colorSecondary: record.colorSecondary ?? colors.secondary,
    marbleSize: record.marbleSize,
    marbleMass: record.marbleMass,
    material: record.material,
  };
}

export function draftFromRecordList(records: RaceParticipantRecord[]): DraftParticipant[] {
  return records.map(draftFromRecord);
}

/** Serializes every persisted field in spawn order for dirty-state comparison. */
export function draftSignature(drafts: readonly DraftParticipant[]): string {
  return JSON.stringify(
    drafts.map((draft) => [
      draft.countryCode,
      draft.displayName ?? "",
      draft.colorPrimary,
      draft.colorSecondary,
      draft.marbleSize,
      draft.marbleMass,
      draft.material,
    ]),
  );
}

export function draftsToInputs(drafts: readonly DraftParticipant[]): RaceParticipantInput[] {
  return drafts.map((draft) => ({
    countryCode: draft.countryCode,
    ...(draft.displayName ? { displayName: draft.displayName } : {}),
    colorPrimary: draft.colorPrimary,
    colorSecondary: draft.colorSecondary,
    marbleSize: draft.marbleSize,
    marbleMass: draft.marbleMass,
    material: draft.material,
  }));
}

export const MATERIAL_LABELS: Readonly<Record<MarbleMaterial, string>> = {
  glass: "Glass",
  glossy: "Glossy",
  matte: "Matte",
};

export const MATERIAL_OPTIONS: readonly MarbleMaterial[] = ["glass", "glossy", "matte"];
