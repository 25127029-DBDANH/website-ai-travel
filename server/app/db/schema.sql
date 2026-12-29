-- File sinh tự động từ app/db/models.py bằng scripts/dump_schema.py. Không sửa tay.

CREATE TABLE app_meta (
	key VARCHAR(64) NOT NULL, 
	value TEXT NOT NULL, 
	updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	PRIMARY KEY (key)
);

CREATE TABLE cuisines (
	code VARCHAR(40) NOT NULL, 
	parent_code VARCHAR(40), 
	name_vi VARCHAR(120) NOT NULL, 
	name_en VARCHAR(120) NOT NULL, 
	sort_order INTEGER NOT NULL, 
	PRIMARY KEY (code), 
	FOREIGN KEY(parent_code) REFERENCES cuisines (code)
);

CREATE TABLE notification_sends (
	id VARCHAR(32) NOT NULL, 
	sender_id VARCHAR(32) NOT NULL, 
	request_key VARCHAR(36) NOT NULL, 
	fingerprint VARCHAR(64) NOT NULL, 
	mode VARCHAR(10) NOT NULL, 
	keyword VARCHAR(254), 
	title VARCHAR(200) NOT NULL, 
	body TEXT NOT NULL, 
	link VARCHAR(500), 
	recipient_count INTEGER NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	deleted_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id), 
	UNIQUE (sender_id, request_key)
);

CREATE TABLE place_exposures (
	owner_key VARCHAR(64) NOT NULL, 
	place_id VARCHAR(128) NOT NULL, 
	shown_count INTEGER NOT NULL, 
	visited_count INTEGER NOT NULL, 
	last_shown_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (owner_key, place_id)
);

CREATE TABLE place_types (
	code VARCHAR(40) NOT NULL, 
	parent_code VARCHAR(40), 
	name_vi VARCHAR(120) NOT NULL, 
	name_en VARCHAR(120) NOT NULL, 
	legacy_category VARCHAR(60), 
	sort_order INTEGER NOT NULL, 
	PRIMARY KEY (code), 
	FOREIGN KEY(parent_code) REFERENCES place_types (code)
);

CREATE TABLE places (
	id VARCHAR(36) NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	name_vi VARCHAR(200), 
	name_en VARCHAR(200), 
	address TEXT NOT NULL, 
	district VARCHAR(60) NOT NULL, 
	latitude FLOAT NOT NULL, 
	longitude FLOAT NOT NULL, 
	category VARCHAR(60) NOT NULL, 
	is_indoor BOOLEAN NOT NULL, 
	open_time VARCHAR(10), 
	close_time VARCHAR(10), 
	hours_text TEXT, 
	entry_fee_vnd INTEGER NOT NULL, 
	average_rating FLOAT, 
	google_place_id VARCHAR(100), 
	photo_url TEXT, 
	photo_is_generic BOOLEAN NOT NULL, 
	source_url TEXT, 
	photo_source_url TEXT, 
	photos TEXT, 
	price_tier VARCHAR(16), 
	price_text TEXT, 
	verified_at VARCHAR(10), 
	description TEXT, 
	tags TEXT NOT NULL, 
	is_active BOOLEAN NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	type_code VARCHAR(40), 
	cuisine_code VARCHAR(40), 
	brand VARCHAR(120), 
	duration_min INTEGER, 
	group_key VARCHAR(200), 
	meal_roles TEXT, 
	best_times TEXT, 
	PRIMARY KEY (id)
);

CREATE INDEX ix_places_category ON places (category);

CREATE INDEX ix_places_district ON places (district);

CREATE INDEX ix_places_group_key ON places (group_key);

CREATE INDEX ix_places_is_indoor ON places (is_indoor);

CREATE INDEX ix_places_type_code ON places (type_code);

CREATE TABLE places_cache (
	id VARCHAR(36) NOT NULL, 
	place_id VARCHAR(100) NOT NULL, 
	data_json TEXT NOT NULL, 
	cached_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	expires_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	PRIMARY KEY (id)
);

CREATE UNIQUE INDEX ix_places_cache_place_id ON places_cache (place_id);

CREATE TABLE usage_counters (
	id VARCHAR(32) NOT NULL, 
	owner_key VARCHAR(80) NOT NULL, 
	metric VARCHAR(48) NOT NULL, 
	period VARCHAR(64) NOT NULL, 
	count INTEGER NOT NULL, 
	updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_usage_counters_owner_metric_period UNIQUE (owner_key, metric, period)
);

CREATE TABLE users (
	id VARCHAR(32) NOT NULL, 
	username VARCHAR(60) NOT NULL, 
	email VARCHAR(254), 
	pending_email VARCHAR(254), 
	email_verified BOOLEAN DEFAULT false NOT NULL, 
	google_sub VARCHAR(64), 
	hashed_password TEXT NOT NULL, 
	password_changed_at TIMESTAMP WITHOUT TIME ZONE, 
	recovery_code_hash TEXT, 
	full_name VARCHAR(120), 
	avatar_url TEXT, 
	ban_reason VARCHAR(300), 
	banned_at TIMESTAMP WITHOUT TIME ZONE, 
	is_active BOOLEAN NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	PRIMARY KEY (id)
);

CREATE INDEX ix_users_email ON users (email);

CREATE UNIQUE INDEX ix_users_google_sub ON users (google_sub);

CREATE UNIQUE INDEX ix_users_username ON users (username);

CREATE UNIQUE INDEX uq_users_email_lower ON users (lower(email));

CREATE UNIQUE INDEX uq_users_username_lower ON users (lower(username));

CREATE TABLE admin_audit_log (
	id VARCHAR(32) NOT NULL, 
	admin_user_id VARCHAR(32), 
	action VARCHAR(32) NOT NULL, 
	target VARCHAR(200), 
	meta TEXT DEFAULT '{}' NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(admin_user_id) REFERENCES users (id) ON DELETE SET NULL
);

CREATE INDEX ix_admin_audit_log_action ON admin_audit_log (action);

CREATE INDEX ix_admin_audit_log_created_at ON admin_audit_log (created_at);

CREATE TABLE dishes (
	code VARCHAR(40) NOT NULL, 
	cuisine_code VARCHAR(40), 
	name_vi VARCHAR(120) NOT NULL, 
	name_en VARCHAR(120) NOT NULL, 
	meal_roles TEXT NOT NULL, 
	sort_order INTEGER NOT NULL, 
	PRIMARY KEY (code), 
	FOREIGN KEY(cuisine_code) REFERENCES cuisines (code)
);

CREATE TABLE notifications (
	id VARCHAR(32) NOT NULL, 
	user_id VARCHAR(32), 
	session_id VARCHAR(36), 
	send_id VARCHAR(32), 
	recipient_key VARCHAR(80) NOT NULL, 
	audience VARCHAR(16) NOT NULL, 
	type VARCHAR(48) NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	body TEXT NOT NULL, 
	link VARCHAR(500), 
	meta TEXT NOT NULL, 
	read_at TIMESTAMP WITHOUT TIME ZONE, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	dedupe_key VARCHAR(160), 
	PRIMARY KEY (id), 
	CONSTRAINT ck_notifications_audience CHECK (audience IN ('user', 'broadcast')), 
	CONSTRAINT uq_notifications_recipient_dedupe UNIQUE (recipient_key, dedupe_key), 
	FOREIGN KEY(send_id) REFERENCES notification_sends (id)
);

CREATE INDEX ix_notifications_audience_created ON notifications (audience, created_at);

CREATE INDEX ix_notifications_created_at ON notifications (created_at);

CREATE INDEX ix_notifications_recipient_created ON notifications (recipient_key, created_at);

CREATE INDEX ix_notifications_recipient_key ON notifications (recipient_key);

CREATE INDEX ix_notifications_send_id ON notifications (send_id);

CREATE INDEX ix_notifications_session_id ON notifications (session_id);

CREATE INDEX ix_notifications_type ON notifications (type);

CREATE INDEX ix_notifications_user_id ON notifications (user_id);

CREATE TABLE password_reset_tokens (
	id VARCHAR(32) NOT NULL, 
	user_id VARCHAR(32) NOT NULL, 
	token_hash VARCHAR(64) NOT NULL, 
	purpose VARCHAR(12) NOT NULL, 
	expires_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	used_at TIMESTAMP WITHOUT TIME ZONE, 
	attempts INTEGER NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	CHECK (purpose IN ('reset', 'email_verify')), 
	FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE, 
	UNIQUE (token_hash)
);

CREATE INDEX ix_password_reset_tokens_user_id ON password_reset_tokens (user_id);

CREATE TABLE payments (
	id VARCHAR(32) NOT NULL, 
	user_id VARCHAR(32), 
	plan_code VARCHAR(20) NOT NULL, 
	billing VARCHAR(20) NOT NULL, 
	amount_vnd INTEGER NOT NULL, 
	provider VARCHAR(32) NOT NULL, 
	status VARCHAR(20) NOT NULL, 
	provider_ref VARCHAR(128), 
	idempotency_key VARCHAR(128) NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	paid_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_payments_billing CHECK (billing IN ('trip_pass', 'monthly', 'yearly')), 
	CONSTRAINT ck_payments_status CHECK (status IN ('pending', 'paid', 'failed')), 
	CONSTRAINT ck_payments_amount_non_negative CHECK (amount_vnd >= 0), 
	CONSTRAINT fk_payments_user_id FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE SET NULL, 
	UNIQUE (idempotency_key)
);

CREATE INDEX ix_payments_user_created ON payments (user_id, created_at);

CREATE INDEX ix_payments_user_id ON payments (user_id);

CREATE TABLE subscriptions (
	id VARCHAR(32) NOT NULL, 
	user_id VARCHAR(32) NOT NULL, 
	plan_code VARCHAR(20) NOT NULL, 
	status VARCHAR(20) NOT NULL, 
	started_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	expires_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	payment_id VARCHAR(32), 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_subscriptions_plan_code CHECK (plan_code IN ('free', 'plus', 'pro')), 
	CONSTRAINT ck_subscriptions_status CHECK (status IN ('active', 'expired', 'canceled')), 
	FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX ix_subscriptions_payment_id ON subscriptions (payment_id);

CREATE INDEX ix_subscriptions_user_id ON subscriptions (user_id);

CREATE INDEX ix_subscriptions_user_status_expires ON subscriptions (user_id, status, expires_at);

CREATE TABLE trips (
	id VARCHAR(32) NOT NULL, 
	user_id VARCHAR(32), 
	session_id VARCHAR(36), 
	title VARCHAR(200) NOT NULL, 
	days INTEGER NOT NULL, 
	budget INTEGER NOT NULL, 
	total_estimated INTEGER NOT NULL, 
	place_count INTEGER NOT NULL, 
	places_per_day INTEGER NOT NULL, 
	companion VARCHAR(20) NOT NULL, 
	member_count INTEGER NOT NULL, 
	transport_mode VARCHAR(20) NOT NULL, 
	start_time VARCHAR(10) NOT NULL, 
	end_time VARCHAR(10) NOT NULL, 
	start_location VARCHAR(200) NOT NULL, 
	start_lat FLOAT, 
	start_lng FLOAT, 
	preferences TEXT NOT NULL, 
	special_notes TEXT, 
	status VARCHAR(20) NOT NULL, 
	share_token VARCHAR(64), 
	cover_photo TEXT, 
	cover_place_name VARCHAR(200), 
	travel_date VARCHAR(10), 
	ai_source TEXT, 
	itinerary_json TEXT NOT NULL, 
	swap_options_json TEXT, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	companion_json TEXT, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_trips_owner_required CHECK (user_id IS NOT NULL OR session_id IS NOT NULL), 
	CONSTRAINT fk_trips_user_id FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX ix_trips_session_id ON trips (session_id);

CREATE UNIQUE INDEX ix_trips_share_token ON trips (share_token);

CREATE INDEX ix_trips_travel_date ON trips (travel_date);

CREATE INDEX ix_trips_user_id ON trips (user_id);

CREATE TABLE feedback (
	id VARCHAR(32) NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	kind VARCHAR(10) NOT NULL, 
	rating INTEGER, 
	other_detail VARCHAR(300), 
	issues TEXT NOT NULL, 
	would_reuse VARCHAR(5), 
	comment VARCHAR(1000) NOT NULL, 
	trip_id VARCHAR(32), 
	page VARCHAR(200), 
	lang VARCHAR(16), 
	app_commit VARCHAR(64), 
	user_id VARCHAR(32), 
	status VARCHAR(10) NOT NULL, 
	admin_note TEXT, 
	PRIMARY KEY (id), 
	CHECK (kind IN ('general','trip')), 
	CHECK (kind <> 'trip' OR rating IS NOT NULL), 
	CHECK (rating BETWEEN 1 AND 5), 
	CHECK (would_reuse IN ('yes','maybe','no')), 
	CHECK (status IN ('new','reviewed','resolved')), 
	CHECK (length(comment) <= 1000), 
	UNIQUE (trip_id), 
	FOREIGN KEY(trip_id) REFERENCES trips (id) ON DELETE SET NULL, 
	FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE SET NULL
);

CREATE TABLE notification_reads (
	id VARCHAR(32) NOT NULL, 
	notification_id VARCHAR(32) NOT NULL, 
	recipient_key VARCHAR(80) NOT NULL, 
	read_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_notification_reads_notif_recipient UNIQUE (notification_id, recipient_key), 
	FOREIGN KEY(notification_id) REFERENCES notifications (id) ON DELETE CASCADE
);

CREATE INDEX ix_notification_reads_notification_id ON notification_reads (notification_id);

CREATE INDEX ix_notification_reads_recipient_key ON notification_reads (recipient_key);

CREATE TABLE place_dishes (
	place_id VARCHAR(36) NOT NULL, 
	dish_code VARCHAR(40) NOT NULL, 
	PRIMARY KEY (place_id, dish_code), 
	FOREIGN KEY(place_id) REFERENCES places (id) ON DELETE CASCADE, 
	FOREIGN KEY(dish_code) REFERENCES dishes (code)
);

CREATE INDEX ix_place_dishes_dish_code ON place_dishes (dish_code);
