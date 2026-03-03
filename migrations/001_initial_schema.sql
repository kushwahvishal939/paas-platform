-- PaaS Platform Schema

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Users table with role-based access
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(50) NOT NULL DEFAULT 'developer' CHECK (role IN ('admin', 'developer', 'viewer')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_email ON users(email);

-- Applications table
CREATE TABLE apps (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    slug VARCHAR(100) UNIQUE NOT NULL,
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    runtime VARCHAR(50) NOT NULL CHECK (runtime IN ('nodejs', 'python')),
    status VARCHAR(50) NOT NULL DEFAULT 'created' CHECK (status IN (
        'created', 'building', 'deploying', 'running', 'failed', 'stopped', 'replacing'
    )),
    -- Kubernetes metadata
    namespace VARCHAR(100),
    -- MongoDB metadata
    mongo_database_name VARCHAR(100),
    mongo_cluster_id VARCHAR(255),
    -- Networking
    public_url VARCHAR(255),
    cloudflare_record_id VARCHAR(255),
    -- Image
    current_image VARCHAR(500),
    current_image_tag VARCHAR(100),
    -- Config
    port INTEGER NOT NULL DEFAULT 3000,
    replicas INTEGER NOT NULL DEFAULT 1,
    cpu_limit VARCHAR(20) NOT NULL DEFAULT '500m',
    memory_limit VARCHAR(20) NOT NULL DEFAULT '512Mi',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_apps_owner ON apps(owner_id);
CREATE INDEX idx_apps_slug ON apps(slug);
CREATE INDEX idx_apps_status ON apps(status);

-- Deployments history
CREATE TABLE deployments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    app_id UUID NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    image_tag VARCHAR(255) NOT NULL,
    deploy_type VARCHAR(50) NOT NULL CHECK (deploy_type IN ('first', 'redeploy', 'replace')),
    status VARCHAR(50) NOT NULL DEFAULT 'pending' CHECK (status IN (
        'pending', 'building', 'pushing', 'deploying', 'live', 'failed', 'rolled_back'
    )),
    -- Tracks what happened during deployment
    build_log TEXT,
    deploy_log TEXT,
    error_message TEXT,
    -- Metadata
    triggered_by UUID REFERENCES users(id),
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_deployments_app ON deployments(app_id);
CREATE INDEX idx_deployments_status ON deployments(status);

-- App secrets (metadata only; actual values stored in GCP Secret Manager)
CREATE TABLE app_secrets (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    app_id UUID NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    key VARCHAR(255) NOT NULL,
    -- Reference to GCP Secret Manager version
    secret_manager_name VARCHAR(500) NOT NULL,
    secret_manager_version VARCHAR(50) NOT NULL DEFAULT 'latest',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(app_id, key)
);

CREATE INDEX idx_app_secrets_app ON app_secrets(app_id);

-- App collaborators for multi-tenant access
CREATE TABLE app_collaborators (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    app_id UUID NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission VARCHAR(50) NOT NULL DEFAULT 'deploy' CHECK (permission IN ('admin', 'deploy', 'view')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(app_id, user_id)
);

-- Deployment health checks
CREATE TABLE health_checks (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    app_id UUID NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    status VARCHAR(50) NOT NULL CHECK (status IN ('healthy', 'unhealthy', 'unknown')),
    response_time_ms INTEGER,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_health_checks_app ON health_checks(app_id);
CREATE INDEX idx_health_checks_time ON health_checks(checked_at);

-- Updated_at trigger
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_updated_at BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER apps_updated_at BEFORE UPDATE ON apps
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER app_secrets_updated_at BEFORE UPDATE ON app_secrets
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();
