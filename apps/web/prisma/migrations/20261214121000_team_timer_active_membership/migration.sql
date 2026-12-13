-- Wait for legacy membership writers without holding a lock on Workspace.
ALTER TABLE "TeamProjectTimer" ADD CONSTRAINT "TeamProjectTimer_workspaceId_activeUserId_fkey" FOREIGN KEY ("workspaceId", "activeUserId")
    REFERENCES "WorkspaceMember"("workspaceId", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;
