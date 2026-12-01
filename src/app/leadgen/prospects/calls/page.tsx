"use client";

import WorkspaceLayout from "@/components/layouts/WorkspaceLayout";
import { CallTodoPage } from "@/components/prospects/ui/CallTodoPage";

export default function LeadgenProspectCallsRoute() {
    return (
        <WorkspaceLayout>
            <CallTodoPage />
        </WorkspaceLayout>
    );
}
