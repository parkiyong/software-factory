import Link from "next/link";
import { ArrowRightIcon, CheckCircle2Icon, CircleIcon } from "lucide-react";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { loadSetupSteps } from "@/services";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const steps = await loadSetupSteps();
  return (
    <Page title="Setup checklist" width="3xl">
      <div className="space-y-3">
        {steps.map((step) => (
          <Card key={step.id}>
            <CardContent className="flex items-center justify-between gap-3 p-4">
              <div className="flex items-start gap-3">
                {step.done ? (
                  <CheckCircle2Icon className="mt-0.5 h-4 w-4 shrink-0 text-success-foreground" />
                ) : (
                  <CircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                )}
                <div>
                  <div className="flex items-center gap-2 text-[13px] font-medium">
                    <span>{step.label}</span>
                    {step.optional && <Badge variant="outline">Optional</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{step.description}</p>
                </div>
              </div>
              <Link
                href={step.href}
                className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs hover:bg-accent"
              >
                <span>{step.done ? "View" : "Configure"}</span>
                <ArrowRightIcon className="h-3 w-3" />
              </Link>
            </CardContent>
          </Card>
        ))}
      </div>
    </Page>
  );
}
