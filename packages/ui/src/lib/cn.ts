import { twMerge } from "tailwind-merge";

export type ClassValue = string | number | null | false | undefined | ClassValue[];

function collect(value: ClassValue, output: string[]): void {
  if (!value) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collect(item, output);
    }
    return;
  }
  output.push(String(value));
}

export function cn(...values: ClassValue[]): string {
  const parts: string[] = [];
  for (const value of values) {
    collect(value, parts);
  }
  return twMerge(parts.join(" "));
}
