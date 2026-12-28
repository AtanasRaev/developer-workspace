DO $access$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT UPDATE ("timezone", "currency") ON "UserPreferences" TO devws_app_runtime;
    END IF;
END;
$access$;
