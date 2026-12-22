DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_roles
        WHERE rolname = 'lms_app'
    ) THEN
        CREATE ROLE lms_app
            LOGIN
            PASSWORD 'lms_app_dev_password';
    END IF;
END
$$;