export interface SetupStep {
  id: "encryption_key" | "github_app" | "harness" | "teams" | "repository" | "first_job";
  label: string;
  description: string;
  href: string;
  done: boolean;
  optional?: true;
}

export function setupRemaining(steps: readonly SetupStep[]): number {
  return steps.filter((step) => !step.optional && !step.done).length;
}

export function nextSetupStep(steps: readonly SetupStep[]): SetupStep | null {
  return steps.find((step) => !step.optional && !step.done) ?? null;
}
