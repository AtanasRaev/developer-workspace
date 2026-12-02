-- CreateEnum
CREATE TYPE "ProjectCurrency" AS ENUM ('AUD', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'INR', 'JPY', 'KRW', 'MXN', 'NOK', 'NZD', 'PLN', 'RON', 'SEK', 'SGD', 'TRY', 'USD', 'ZAR');

-- CreateTable
CREATE TABLE "Project" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "creationKey" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Project_revision_check" CHECK ("revision" >= 0)
);

-- CreateTable
CREATE TABLE "ProjectRate" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "currency" "ProjectCurrency" NOT NULL,
    "effectiveAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectRate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProjectRate_revision_check" CHECK ("revision" > 0),
    CONSTRAINT "ProjectRate_amount_check" CHECK ("amount" >= 0 AND "amount" <> 'NaN'::numeric)
);

-- CreateIndex
CREATE INDEX "Project_workspaceId_archivedAt_id_idx" ON "Project"("workspaceId", "archivedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Project_workspaceId_id_key" ON "Project"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Project_workspaceId_creationKey_key" ON "Project"("workspaceId", "creationKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectRate_workspaceId_projectId_revision_key" ON "ProjectRate"("workspaceId", "projectId", "revision");

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectRate" ADD CONSTRAINT "ProjectRate_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

