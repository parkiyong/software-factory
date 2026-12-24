"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { confirmKeyBackupAction } from "@/app/actions";
import { Page } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function EncryptionKeySetupPage() {
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  return (
    <Page crumb="Encryption key backup" parent={{ label: "Setup", href: "/setup" }} width="2xl">
      <Card>
        <CardHeader>
          <CardTitle>Back up FACTORY_ENCRYPTION_KEY</CardTitle>
          <CardDescription>
            Secrets, harness credentials, and GitHub App private keys in PostgreSQL are sealed with AES-256-GCM using FACTORY_ENCRYPTION_KEY.
            For safety, the key itself is never displayed here.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className="mt-0.5"
            />
            <span>I have stored a copy of <code>FACTORY_ENCRYPTION_KEY</code> safely outside this container host.</span>
          </label>
          <Button
            size="sm"
            disabled={!checked || busy}
            onClick={async () => {
              setBusy(true);
              await confirmKeyBackupAction();
              router.push("/setup");
            }}
          >
            Confirm backup
          </Button>
        </CardContent>
      </Card>
    </Page>
  );
}
