import type { ProjectStatus } from "@marble-studio/shared-types";

export function projectStatusVariant(status: ProjectStatus): "success" | "warning" | "secondary" {
  switch (status) {
    case "ACTIVE":
      return "success";
    case "DRAFT":
      return "warning";
    case "ARCHIVED":
      return "secondary";
  }
}
