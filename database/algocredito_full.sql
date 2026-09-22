--
-- PostgreSQL database dump
--

-- Dumped from database version 15.10
-- Dumped by pg_dump version 15.10

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = on;

--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: client_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.client_status AS ENUM (
    'ACTIVE',
    'INACTIVE'
);


--
-- Name: installment_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.installment_status AS ENUM (
    'PENDING',
    'PARTIAL',
    'PAID'
);


--
-- Name: loan_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.loan_status AS ENUM (
    'DRAFT',
    'ACTIVE',
    'PAID',
    'DEFAULTED',
    'CANCELED'
);


--
-- Name: member_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.member_role AS ENUM (
    'OWNER',
    'ADMIN',
    'COLLECTOR',
    'VIEWER'
);


--
-- Name: payment_frequency; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.payment_frequency AS ENUM (
    'WEEKLY',
    'BIWEEKLY',
    'MONTHLY'
);


--
-- Name: payment_method; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.payment_method AS ENUM (
    'CASH',
    'TRANSFER',
    'CARD',
    'OTHER'
);


--
-- Name: subscription_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.subscription_status AS ENUM (
    'TRIALING',
    'ACTIVE',
    'PAST_DUE',
    'CANCELED'
);


--
-- Name: set_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    user_id uuid,
    action character varying(80) NOT NULL,
    entity_type character varying(80) NOT NULL,
    entity_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.audit_logs FORCE ROW LEVEL SECURITY;


--
-- Name: clients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clients (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    document_number character varying(40),
    first_name character varying(80) NOT NULL,
    last_name character varying(80) NOT NULL,
    phone character varying(40) NOT NULL,
    email character varying(254),
    address text,
    occupation character varying(120),
    notes text,
    status public.client_status DEFAULT 'ACTIVE'::public.client_status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.clients FORCE ROW LEVEL SECURITY;


--
-- Name: installments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.installments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    installment_number integer NOT NULL,
    due_date date NOT NULL,
    principal_amount numeric(14,2) NOT NULL,
    interest_amount numeric(14,2) NOT NULL,
    total_amount numeric(14,2) NOT NULL,
    paid_amount numeric(14,2) DEFAULT 0 NOT NULL,
    balance_after numeric(14,2) NOT NULL,
    status public.installment_status DEFAULT 'PENDING'::public.installment_status NOT NULL,
    paid_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.installments FORCE ROW LEVEL SECURITY;


--
-- Name: loans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.loans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    client_id uuid NOT NULL,
    loan_number character varying(32) NOT NULL,
    principal numeric(14,2) NOT NULL,
    annual_interest_rate numeric(7,4) NOT NULL,
    installment_count integer NOT NULL,
    frequency public.payment_frequency NOT NULL,
    disbursement_date date NOT NULL,
    first_payment_date date NOT NULL,
    total_interest numeric(14,2) NOT NULL,
    total_payable numeric(14,2) NOT NULL,
    status public.loan_status DEFAULT 'ACTIVE'::public.loan_status NOT NULL,
    purpose text,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT loans_annual_interest_rate_check CHECK ((annual_interest_rate >= (0)::numeric)),
    CONSTRAINT loans_installment_count_check CHECK ((installment_count > 0)),
    CONSTRAINT loans_principal_check CHECK ((principal > (0)::numeric))
);

ALTER TABLE ONLY public.loans FORCE ROW LEVEL SECURITY;


--
-- Name: memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.memberships (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role public.member_role DEFAULT 'VIEWER'::public.member_role NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: organizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organizations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(140) NOT NULL,
    slug character varying(160) NOT NULL,
    currency character(3) DEFAULT 'DOP'::bpchar NOT NULL,
    timezone character varying(80) DEFAULT 'America/Santo_Domingo'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: payment_allocations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payment_allocations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    payment_id uuid NOT NULL,
    installment_id uuid NOT NULL,
    amount numeric(14,2) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payment_allocations_amount_check CHECK ((amount > (0)::numeric))
);

ALTER TABLE ONLY public.payment_allocations FORCE ROW LEVEL SECURITY;


--
-- Name: payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    loan_id uuid NOT NULL,
    receipt_number character varying(32) NOT NULL,
    amount numeric(14,2) NOT NULL,
    payment_date timestamp with time zone NOT NULL,
    method public.payment_method NOT NULL,
    reference character varying(120),
    notes text,
    received_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payments_amount_check CHECK ((amount > (0)::numeric))
);

ALTER TABLE ONLY public.payments FORCE ROW LEVEL SECURITY;


--
-- Name: plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code character varying(40) NOT NULL,
    name character varying(80) NOT NULL,
    price_monthly numeric(12,2) DEFAULT 0 NOT NULL,
    max_users integer,
    max_active_loans integer,
    features jsonb DEFAULT '[]'::jsonb NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    status public.subscription_status DEFAULT 'TRIALING'::public.subscription_status NOT NULL,
    trial_ends_at timestamp with time zone,
    current_period_ends_at timestamp with time zone,
    provider character varying(40),
    provider_customer_id character varying(160),
    provider_subscription_id character varying(160),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.subscriptions FORCE ROW LEVEL SECURITY;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(140) NOT NULL,
    username character varying(254),
    email character varying(254) NOT NULL,
    password_hash text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Data for Name: audit_logs; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, metadata, created_at) FROM stdin;
abb869f7-2a2a-4a90-a3ce-b3e8c02a5245	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	30d18e09-3df1-4fec-b7f5-691b12db4c2b	LOAN_CREATED	loan	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	{"principal": 100000, "installments": 12}	2026-07-23 23:30:50.759276-04
11df26f1-8e30-4953-af1b-51dd9f8ce781	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	30d18e09-3df1-4fec-b7f5-691b12db4c2b	CLIENT_CREATED	client	93204b1c-9f89-410c-9a62-999046d6b76a	{}	2026-07-23 23:29:55.505448-04
\.


--
-- Data for Name: clients; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.clients (id, tenant_id, document_number, first_name, last_name, phone, email, address, occupation, notes, status, created_at, updated_at) FROM stdin;
93204b1c-9f89-410c-9a62-999046d6b76a	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	2439024	juan	jose	79234892	juan@juan.com	test	test		ACTIVE	2026-07-23 23:29:55.505448-04	2026-07-23 23:29:55.505448-04
\.


--
-- Data for Name: installments; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.installments (id, tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount, total_amount, paid_amount, balance_after, status, paid_at, created_at) FROM stdin;
5ee6fd64-69e3-42dc-aeb0-858d2caf36eb	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	1	2026-08-24	7455.96	2000.00	9455.96	0.00	92544.04	PENDING	\N	2026-07-23 23:30:50.759276-04
43c73fde-e83e-48c1-952e-29b45247b04e	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	2	2026-09-24	7605.08	1850.88	9455.96	0.00	84938.96	PENDING	\N	2026-07-23 23:30:50.759276-04
3482e72a-2b70-4738-b9e1-4476e501e9ef	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	3	2026-10-24	7757.18	1698.78	9455.96	0.00	77181.78	PENDING	\N	2026-07-23 23:30:50.759276-04
ff6c8e39-0478-4e27-8105-b388ece9af7f	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	4	2026-11-24	7912.32	1543.64	9455.96	0.00	69269.46	PENDING	\N	2026-07-23 23:30:50.759276-04
4513df50-e95d-4040-9a39-4f10131a79a1	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	5	2026-12-24	8070.57	1385.39	9455.96	0.00	61198.89	PENDING	\N	2026-07-23 23:30:50.759276-04
4b9c0edf-d108-419a-b74f-a55f06bc61e0	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	6	2027-01-24	8231.98	1223.98	9455.96	0.00	52966.91	PENDING	\N	2026-07-23 23:30:50.759276-04
2d3d0ed6-5a44-4372-babb-fb58968ccd43	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	7	2027-02-24	8396.62	1059.34	9455.96	0.00	44570.29	PENDING	\N	2026-07-23 23:30:50.759276-04
867c8051-63f4-46a0-8ac7-5ee0c817ef4e	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	8	2027-03-24	8564.55	891.41	9455.96	0.00	36005.74	PENDING	\N	2026-07-23 23:30:50.759276-04
c2c7a4ed-a5bb-4cad-a658-536f3d25eda1	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	9	2027-04-24	8735.85	720.11	9455.96	0.00	27269.89	PENDING	\N	2026-07-23 23:30:50.759276-04
2b8c4276-3cf2-417d-bf26-e9b9efc5caa4	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	10	2027-05-24	8910.56	545.40	9455.96	0.00	18359.33	PENDING	\N	2026-07-23 23:30:50.759276-04
ec2fa54f-f5de-47c2-849e-3881530e95a4	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	11	2027-06-24	9088.77	367.19	9455.96	0.00	9270.56	PENDING	\N	2026-07-23 23:30:50.759276-04
81572b28-ad77-4f55-8166-5635029ddc65	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	12	2027-07-24	9270.56	185.41	9455.97	0.00	0.00	PENDING	\N	2026-07-23 23:30:50.759276-04
\.


--
-- Data for Name: loans; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, total_interest, total_payable, status, purpose, created_by, created_at, updated_at) FROM stdin;
9b4d94e2-b84b-4d32-9869-3ddfd8f3b991	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	93204b1c-9f89-410c-9a62-999046d6b76a	PRE-2026-63850766	100000.00	24.0000	12	MONTHLY	2026-07-24	2026-08-24	13471.53	113471.53	ACTIVE		30d18e09-3df1-4fec-b7f5-691b12db4c2b	2026-07-23 23:30:50.759276-04	2026-07-23 23:30:50.759276-04
\.


--
-- Data for Name: memberships; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.memberships (id, tenant_id, user_id, role, created_at) FROM stdin;
55eccd61-c10e-4042-a7e0-6efb5e86d27d	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	30d18e09-3df1-4fec-b7f5-691b12db4c2b	OWNER	2026-07-23 23:12:59.405653-04
96fe845d-4b9f-4b28-9c7d-899ecbc52132	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	4ea4c5c9-06b0-4bf7-b8ad-cd2c142cbad7	COLLECTOR	2026-07-23 23:15:18.015451-04
2e8be2e4-be56-4e24-96cc-5a78cd25ccc7	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	4db7850c-b669-4140-977a-ad97e5bffaaf	COLLECTOR	2026-07-23 23:17:29.066438-04
\.


--
-- Data for Name: organizations; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.organizations (id, name, slug, currency, timezone, created_at, updated_at) FROM stdin;
d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	Finanzas Demo	finanzas-demo-ce6f	DOP	America/Santo_Domingo	2026-07-23 23:12:59.405653-04	2026-07-23 23:12:59.405653-04
\.


--
-- Data for Name: payment_allocations; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.payment_allocations (id, tenant_id, payment_id, installment_id, amount, created_at) FROM stdin;
\.


--
-- Data for Name: payments; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.payments (id, tenant_id, loan_id, receipt_number, amount, payment_date, method, reference, notes, received_by, created_at) FROM stdin;
\.


--
-- Data for Name: plans; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.plans (id, code, name, price_monthly, max_users, max_active_loans, features, is_active, created_at) FROM stdin;
18f8036f-9c43-485f-9450-0bf8b0f90e41	STARTER	Inicial	0.00	3	100	["Clientes y préstamos", "Cobros y recibos", "Panel de control"]	t	2026-07-23 23:10:07.609287-04
ee45433f-f0cc-4615-ad39-50ed1e994958	PRO	Profesional	2490.00	10	1000	["Todo en Inicial", "Equipo de cobradores", "Reportes avanzados", "Soporte prioritario"]	t	2026-07-23 23:10:07.609287-04
9dc87b7d-b96d-428b-a2be-398eccf2dabf	BUSINESS	Empresa	5990.00	\N	\N	["Todo en Profesional", "Usuarios ilimitados", "API e integraciones", "Soporte dedicado"]	t	2026-07-23 23:10:07.609287-04
\.


--
-- Data for Name: subscriptions; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.subscriptions (id, tenant_id, plan_id, status, trial_ends_at, current_period_ends_at, provider, provider_customer_id, provider_subscription_id, created_at, updated_at) FROM stdin;
a7253efa-7ede-4429-b165-7641cb8aa36e	d5216cb4-c7b8-4bdc-b1f8-9195299aafdb	18f8036f-9c43-485f-9450-0bf8b0f90e41	TRIALING	2026-08-06 23:12:59.405653-04	\N	\N	\N	\N	2026-07-23 23:12:59.405653-04	2026-07-23 23:12:59.405653-04
\.


--
-- Data for Name: users; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.users (id, name, username, email, password_hash, is_active, created_at, updated_at) FROM stdin;
30d18e09-3df1-4fec-b7f5-691b12db4c2b	Usuario Demo	usuario.demo	demo.20260724@example.com	$2a$12$79NSFMO1ZOzZH7JRLyAr4eORxJvLy0qlmLJIDQ4AEDMsYK02yNL/q	t	2026-07-23 23:12:59.405653-04	2026-07-23 23:12:59.405653-04
4ea4c5c9-06b0-4bf7-b8ad-cd2c142cbad7	juan jose	juan.jose	carlos@empresa.com	$2a$12$FuAFdycOtElGUDpb8rfebeqKaHSqsIxc4P6C/MLROWtFiGESfuOQm	t	2026-07-23 23:15:18.015451-04	2026-07-23 23:15:18.015451-04
4db7850c-b669-4140-977a-ad97e5bffaaf	carlos	carlos	carlos@empresa.co	$2a$12$WjnaaMxBDaerCKcKPfOUqOeibzPuSWk7F4K4N2mcRo3Yr/2PduBkG	t	2026-07-23 23:17:29.066438-04	2026-07-23 23:17:29.066438-04
\.


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);


--
-- Name: clients clients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clients
    ADD CONSTRAINT clients_pkey PRIMARY KEY (id);


--
-- Name: clients clients_tenant_id_document_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clients
    ADD CONSTRAINT clients_tenant_id_document_number_key UNIQUE (tenant_id, document_number);


--
-- Name: clients clients_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clients
    ADD CONSTRAINT clients_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: installments installments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.installments
    ADD CONSTRAINT installments_pkey PRIMARY KEY (id);


--
-- Name: installments installments_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.installments
    ADD CONSTRAINT installments_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: installments installments_tenant_id_loan_id_installment_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.installments
    ADD CONSTRAINT installments_tenant_id_loan_id_installment_number_key UNIQUE (tenant_id, loan_id, installment_number);


--
-- Name: loans loans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loans
    ADD CONSTRAINT loans_pkey PRIMARY KEY (id);


--
-- Name: loans loans_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loans
    ADD CONSTRAINT loans_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: loans loans_tenant_id_loan_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loans
    ADD CONSTRAINT loans_tenant_id_loan_number_key UNIQUE (tenant_id, loan_number);


--
-- Name: memberships memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_pkey PRIMARY KEY (id);


--
-- Name: memberships memberships_tenant_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_tenant_id_user_id_key UNIQUE (tenant_id, user_id);


--
-- Name: organizations organizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);


--
-- Name: organizations organizations_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_slug_key UNIQUE (slug);


--
-- Name: payment_allocations payment_allocations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_allocations
    ADD CONSTRAINT payment_allocations_pkey PRIMARY KEY (id);


--
-- Name: payments payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (id);


--
-- Name: payments payments_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: payments payments_tenant_id_receipt_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_tenant_id_receipt_number_key UNIQUE (tenant_id, receipt_number);


--
-- Name: plans plans_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plans
    ADD CONSTRAINT plans_code_key UNIQUE (code);


--
-- Name: plans plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plans
    ADD CONSTRAINT plans_pkey PRIMARY KEY (id);


--
-- Name: subscriptions subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_pkey PRIMARY KEY (id);


--
-- Name: subscriptions subscriptions_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_tenant_id_key UNIQUE (tenant_id);


--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: idx_audit_tenant_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_tenant_date ON public.audit_logs USING btree (tenant_id, created_at DESC);


--
-- Name: idx_clients_tenant_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_clients_tenant_name ON public.clients USING btree (tenant_id, last_name, first_name);


--
-- Name: idx_installments_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_installments_due ON public.installments USING btree (tenant_id, due_date, status);


--
-- Name: idx_loans_tenant_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_loans_tenant_status ON public.loans USING btree (tenant_id, status);


--
-- Name: idx_memberships_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_memberships_user ON public.memberships USING btree (user_id);


--
-- Name: idx_payments_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_payments_date ON public.payments USING btree (tenant_id, payment_date DESC);


--
-- Name: clients clients_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER clients_updated_at BEFORE UPDATE ON public.clients FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: loans loans_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER loans_updated_at BEFORE UPDATE ON public.loans FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: organizations organizations_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER organizations_updated_at BEFORE UPDATE ON public.organizations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: subscriptions subscriptions_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER subscriptions_updated_at BEFORE UPDATE ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: users users_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: audit_logs audit_logs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: audit_logs audit_logs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: clients clients_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clients
    ADD CONSTRAINT clients_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: installments installments_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.installments
    ADD CONSTRAINT installments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: installments installments_tenant_id_loan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.installments
    ADD CONSTRAINT installments_tenant_id_loan_id_fkey FOREIGN KEY (tenant_id, loan_id) REFERENCES public.loans(tenant_id, id) ON DELETE CASCADE;


--
-- Name: loans loans_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loans
    ADD CONSTRAINT loans_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: loans loans_tenant_id_client_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loans
    ADD CONSTRAINT loans_tenant_id_client_id_fkey FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id);


--
-- Name: loans loans_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loans
    ADD CONSTRAINT loans_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: memberships memberships_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: memberships memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: payment_allocations payment_allocations_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_allocations
    ADD CONSTRAINT payment_allocations_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: payment_allocations payment_allocations_tenant_id_installment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_allocations
    ADD CONSTRAINT payment_allocations_tenant_id_installment_id_fkey FOREIGN KEY (tenant_id, installment_id) REFERENCES public.installments(tenant_id, id);


--
-- Name: payment_allocations payment_allocations_tenant_id_payment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_allocations
    ADD CONSTRAINT payment_allocations_tenant_id_payment_id_fkey FOREIGN KEY (tenant_id, payment_id) REFERENCES public.payments(tenant_id, id) ON DELETE CASCADE;


--
-- Name: payments payments_received_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_received_by_fkey FOREIGN KEY (received_by) REFERENCES public.users(id);


--
-- Name: payments payments_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: payments payments_tenant_id_loan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_tenant_id_loan_id_fkey FOREIGN KEY (tenant_id, loan_id) REFERENCES public.loans(tenant_id, id);


--
-- Name: subscriptions subscriptions_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.plans(id);


--
-- Name: subscriptions subscriptions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: audit_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: clients; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;

--
-- Name: installments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.installments ENABLE ROW LEVEL SECURITY;

--
-- Name: loans; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.loans ENABLE ROW LEVEL SECURITY;

--
-- Name: payment_allocations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.payment_allocations ENABLE ROW LEVEL SECURITY;

--
-- Name: payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

--
-- Name: subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_logs tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.audit_logs USING ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)) WITH CHECK ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid));


--
-- Name: clients tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.clients USING ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)) WITH CHECK ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid));


--
-- Name: installments tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.installments USING ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)) WITH CHECK ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid));


--
-- Name: loans tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.loans USING ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)) WITH CHECK ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid));


--
-- Name: payment_allocations tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.payment_allocations USING ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)) WITH CHECK ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid));


--
-- Name: payments tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.payments USING ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)) WITH CHECK ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid));


--
-- Name: subscriptions tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.subscriptions USING ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)) WITH CHECK ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid));


--
-- PostgreSQL database dump complete
--

\echo 'Aplicando actualización multi-tenant 002...'
\ir algocredito_upgrade_002.sql
\echo 'Aplicando refuerzo de seguridad 003...'
\ir algocredito_upgrade_003_security.sql
\echo 'Aplicando roles y permisos 004...'
\ir algocredito_upgrade_004_roles_permissions.sql
\echo 'Aplicando controles de contraseña 005...'
\ir algocredito_upgrade_005_password_controls.sql
\echo 'Aplicando pagos de cuota y abonos a capital 006...'
\ir algocredito_upgrade_006_principal_prepayments.sql
\echo 'Aplicando centro de auditoría 007...'
\ir algocredito_upgrade_007_audit_center.sql
\echo 'Aplicando perfil y políticas empresariales 008...'
\ir algocredito_upgrade_008_profile_company_policies.sql
\echo 'Aplicando retención de auditoría 009...'
\ir algocredito_upgrade_009_audit_retention.sql
\echo 'Aplicando vencimiento real de prueba y moneda histórica 010...'
\ir algocredito_upgrade_010_trial_currency_history.sql
\echo 'Aplicando duración de sesión y horario de acceso 011...'
\ir algocredito_upgrade_011_session_policies.sql
\echo 'Aplicando registro revocable de sesiones JWT 012...'
\ir algocredito_upgrade_012_revocable_jwt_sessions.sql
\echo 'Aplicando aprobación de clientes y cobros móviles idempotentes 013...'
\ir algocredito_upgrade_013_client_approval_mobile_collections.sql
\echo 'Aplicando horarios reutilizables y excepciones 014...'
\ir algocredito_upgrade_014_reusable_access_schedules.sql
\echo 'Aplicando fechas estrictas, saldos históricos y recibos 015...'
\ir algocredito_upgrade_015_payment_dates_and_receipts.sql
\echo 'Aplicando sesiones vinculadas DPoP y refresh rotativo 016...'
\ir algocredito_upgrade_016_dpop_bound_sessions.sql

\ir algocredito_upgrade_017_legacy_payment_receipts.sql
\echo 'Aplicando integridad financiera y anulación de pagos 018...'
\ir algocredito_upgrade_018_financial_integrity_and_payment_voids.sql
\echo 'Aplicando aislamiento de roles y permisos de cobrador 019...'
\ir algocredito_upgrade_019_role_tenant_isolation.sql
\echo 'Reparando permiso de anulación de pagos para administradores 020...'
\ir algocredito_upgrade_020_admin_payment_void_permission.sql
\echo 'Aplicando MFA TOTP, preautenticación y recuperación 021...'
\ir algocredito_upgrade_021_totp_mfa.sql
\echo 'Aplicando identidad global, documentos y límite total de prueba 022...'
\ir algocredito_upgrade_022_identity_clients_trial_limits.sql
\echo 'Aplicando documentos, contratos y desembolso controlado 023...'
\ir algocredito_upgrade_023_documents_contracts_disbursement.sql
\echo 'Aplicando username obligatorio y normalizado 024...'
\ir algocredito_upgrade_024_deployment_usernames.sql
\echo 'Aplicando reaperturas, identidad de equipo y expediente documental 025...'
\ir algocredito_upgrade_025_workflows_documents_search.sql
\echo 'Aplicando productos, garantías, cobranza, reestructuraciones y reversos 026...'
\ir algocredito_upgrade_026_loan_products_guarantees_collections_workouts.sql
\echo 'Aplicando notificaciones internas y reportes confiables 027...'
\ir algocredito_upgrade_027_notifications_reports.sql
\echo 'Aplicando políticas centrales versionadas y doble aprobación 028...'
\ir algocredito_upgrade_028_central_tenant_policies.sql
\echo 'Aplicando archivo, anonimización y purga segura de clientes rechazados 029...'
\ir algocredito_upgrade_029_rejected_client_lifecycle.sql
\echo 'Aplicando preferencias y estado automático de notificaciones 030...'
\ir algocredito_upgrade_030_notification_preferences.sql
\echo 'Aplicando desglose y vistas del cronograma de amortización 031...'
\ir algocredito_upgrade_031_amortization_schedule_views.sql
\echo 'Corrigiendo reconstrucción de pagos revertidos 032...'
\ir algocredito_upgrade_032_amortization_voided_backfill.sql

\echo 'Aplicando antigüedad de cartera configurable 033...'
\ir algocredito_upgrade_033_portfolio_aging.sql
\echo 'Aplicando segmentación y asignación de cartera 034...'
\ir algocredito_upgrade_034_portfolio_segmentation_assignments.sql
\echo 'Aplicando metas mensuales de cobro 035...'
\ir algocredito_upgrade_035_monthly_collection_goals.sql
\echo 'Aplicando tasa de interés promedio ponderada 036...'
\ir algocredito_upgrade_036_weighted_portfolio_interest_rate.sql
\echo 'Aplicando cálculo retroactivo y atribución histórica de metas 037...'
\ir algocredito_upgrade_037_collection_goal_attribution.sql
\echo 'Aplicando períodos mensuales estrictos y compatibilidad de atribución 038...'
\ir algocredito_upgrade_038_strict_monthly_goals.sql
