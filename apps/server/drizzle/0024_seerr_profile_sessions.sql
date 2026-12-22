CREATE TABLE "seerr_profile_session" (
  "profile_id" uuid PRIMARY KEY NOT NULL,
  "seerr_user_id" text NOT NULL,
  "session_cookie_encrypted" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "seerr_profile_session" ADD CONSTRAINT "seerr_profile_session_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;
