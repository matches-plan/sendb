"use client";

import WorkspaceLayout from "@/components/layouts/WorkspaceLayout";
import { ProspectListPage } from "@/components/prospects/ui/ProspectListPage";

export default function LeadgenProspectsRoute() {
    return (
        <WorkspaceLayout>
            <ProspectListPage />
        </WorkspaceLayout>
    );
}
