BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "Project"
    ADD COLUMN "budgetAmount" DECIMAL(17, 2),
    ADD COLUMN "budgetCurrency" "ProjectCurrency",
    ADD CONSTRAINT "Project_budget_pair_check"
        CHECK (("budgetAmount" IS NULL) = ("budgetCurrency" IS NULL)),
    ADD CONSTRAINT "Project_budget_amount_check"
        CHECK ("budgetAmount" > 0 AND "budgetAmount" <> 'NaN'::numeric),
    ADD CONSTRAINT "Project_budget_minor_units_check"
        CHECK ("budgetCurrency" NOT IN ('JPY', 'KRW') OR "budgetAmount" = trunc("budgetAmount"));

COMMIT;
