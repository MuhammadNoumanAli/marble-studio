import {
  buttonVariants,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@marble-studio/ui";
import { Link } from "react-router-dom";

export function NotAvailablePage({
  title,
  phase,
  notFound = false,
}: {
  title: string;
  phase: string;
  notFound?: boolean;
}) {
  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader>
        <CardTitle>{notFound ? "Page not found" : `${title} is not built yet`}</CardTitle>
        <CardDescription>
          {notFound
            ? "The requested route does not exist in Phase 1."
            : `This module is scheduled for Phase ${phase} of the development roadmap. It has not been implemented, so no placeholder data or controls are shown.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-3">
        <Link to="/projects" className={buttonVariants()}>
          Go to projects
        </Link>
        <Link to="/" className={buttonVariants({ variant: "outline" })}>
          Back to dashboard
        </Link>
      </CardContent>
    </Card>
  );
}
