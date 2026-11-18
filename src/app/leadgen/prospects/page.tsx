"use client";

import WorkspaceLayout from "@/components/layouts/WorkspaceLayout";
import { ProspectsPage } from "@/components/prospects/ui/ProspectsPage";

export default function LeadgenProspectsRoute() {
    return (
        <WorkspaceLayout>
            <ProspectsPage />
        </WorkspaceLayout>
    );
}
