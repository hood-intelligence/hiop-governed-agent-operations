terraform {
  required_version = ">= 1.6.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 6.0, < 8.0"
    }
  }
}

variable "project_id" {
  type        = string
  description = "Existing Hood Intelligence Google Cloud project ID."
}

variable "region" {
  type        = string
  description = "Region for the dedicated Firestore control database."
  default     = "us-central1"
}

variable "runtime_service_account_id" {
  type        = string
  description = "Cloud Run runtime service account ID."
  default     = "hiop-control-runtime"
}

provider "google" {
  project = var.project_id
  region  = var.region
}

resource "google_project_service" "firestore" {
  project            = var.project_id
  service            = "firestore.googleapis.com"
  disable_on_destroy = false
}

resource "google_firestore_database" "control" {
  project                 = var.project_id
  name                    = "hiop-control"
  location_id             = var.region
  type                    = "FIRESTORE_NATIVE"
  concurrency_mode        = "OPTIMISTIC"
  delete_protection_state = "DELETE_PROTECTION_ENABLED"
  deletion_policy         = "PREVENT"

  depends_on = [google_project_service.firestore]
}

resource "google_service_account" "runtime" {
  project      = var.project_id
  account_id   = var.runtime_service_account_id
  display_name = "HIOP shared control-plane runtime"
}

resource "google_project_iam_member" "firestore_user" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.runtime.email}"

  condition {
    title       = "HIOP dedicated control database only"
    description = "Limit the runtime identity to the dedicated HIOP control database."
    expression  = "resource.name == \"projects/${var.project_id}/databases/hiop-control\""
  }
}

output "firestore_database" {
  value       = google_firestore_database.control.name
  description = "Dedicated Firestore database ID for HIOP control state."
}

output "runtime_service_account" {
  value       = google_service_account.runtime.email
  description = "Attach this service account to the separately reviewed Cloud Run service."
}

resource "google_firestore_field" "approval_nonce_expiry_ttl" {
  project    = var.project_id
  database   = google_firestore_database.control.name
  collection = "hiop_control"
  field      = "expires_at"

  ttl_config {}

  depends_on = [google_firestore_database.control]
}
