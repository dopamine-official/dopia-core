-- Attendance credits (DOMAIN/PAYMENT/BE 3-2-3): one attendance grant per account per day in Taipei.
CREATE UNIQUE INDEX credit_grants_attendance_day
    ON credit_grants (account_id, (CAST(created_at AT TIME ZONE 'Asia/Taipei' AS date)))
    WHERE source = 'attendance';
