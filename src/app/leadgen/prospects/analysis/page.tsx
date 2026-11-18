"use client";

import WorkspaceLayout from "@/components/layouts/WorkspaceLayout";
import { AnalysisPage } from "@/components/prospects/ui/AnalysisPage";

export default function ProspectAnalysisRoute() {
    return (
        <WorkspaceLayout>
            <AnalysisPage />
        </WorkspaceLayout>
    );
}
