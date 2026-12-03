-- PAYMENT: DOMAIN/PAYMENT/BE/3-2-DB-SCHEMA.md. Rows are never deleted.

CREATE TABLE credit_grants (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL,
    kind       text NOT NULL CHECK (kind IN ('free', 'paid')),
    source     text NOT NULL,
    amount     integer NOT NULL CHECK (amount > 0),
    remaining  integer NOT NULL,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT credit_grants_remaining CHECK (remaining >= 0 AND remaining <= amount)
);

CREATE INDEX credit_grants_account ON credit_grants (account_id, expires_at);

CREATE TABLE credit_charges (
    id          uuid PRIMARY KEY,
    account_id  uuid NOT NULL,
    turn_id     uuid,
    amount      integer NOT NULL CHECK (amount > 0),
    refunded_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX credit_charges_turn ON credit_charges (turn_id);

CREATE TABLE credit_charge_parts (
    charge_id uuid NOT NULL REFERENCES credit_charges (id),
    grant_id  uuid NOT NULL REFERENCES credit_grants (id),
    amount    integer NOT NULL CHECK (amount > 0),
    PRIMARY KEY (charge_id, grant_id)
);

-- Only the server reads these tables (V13).
ALTER TABLE credit_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_charge_parts ENABLE ROW LEVEL SECURITY;
