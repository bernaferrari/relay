-- For the new dedicated relay database only, after creating a plain LOGIN role.
BEGIN;
DO $$
BEGIN
    IF current_database() <> 'relay' THEN
        RAISE EXCEPTION 'Connect to the new relay database first';
    END IF;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE relay TO relay_host;
GRANT USAGE, CREATE ON SCHEMA public TO relay_host;
COMMIT;
