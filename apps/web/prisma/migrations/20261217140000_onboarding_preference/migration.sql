ALTER TABLE "UserPreferences"
ADD COLUMN "onboardingHidden" BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF to_regrole('devws_app_runtime') IS NOT NULL THEN
    EXECUTE format(
      'GRANT UPDATE ("onboardingHidden", "updatedAt") ON %I."UserPreferences" TO devws_app_runtime',
      current_schema()
    );
  END IF;
END $$;
