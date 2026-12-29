# Sprout on Nomad: the web frontend, the API and a single PostgreSQL. README.md beside this file explains
# how to create the volumes and secrets it needs. Then:
#
#   nomad job run -var image_tag=sha-<commit> -var public_url=https://sprout.example.com nomad/sprout.nomad.hcl
#
# Serve it over HTTPS: the session cookie is marked Secure, so sign-in will not
# work over plain HTTP from anywhere but localhost.

variable "image_tag" {
  type        = string
  description = "Tag of Sprout's own images, e.g. sha-3e11b34 for a build of main."
}

variable "web_image" {
  type        = string
  default     = "ghcr.io/zephrynis/sprout-web"
  description = "Image of the web frontend, without its tag."
}

variable "api_image" {
  type        = string
  default     = "ghcr.io/zephrynis/sprout-api"
  description = "Image of the API, without its tag."
}

variable "public_url" {
  type        = string
  default     = ""
  description = "The address people open Sprout at. Needed for signing in to GitHub, GitLab or Forgejo, and for the MCP server behind a proxy that terminates TLS."
}

variable "datacenters" {
  type        = list(string)
  default     = ["*"]
  description = "Datacenters the job may run in."
}

variable "port" {
  type        = number
  default     = 8080
  description = "Port of the node that Sprout is served on, over plain HTTP."
}

# The name matters: Nomad lets this job, and no other, read its secrets from the variable nomad/jobs/sprout.
job "sprout" {
  datacenters = var.datacenters
  type        = "service"

  # One group, so the tasks share a network of their own: they reach each other on 127.0.0.1, and only the
  # web frontend can be reached from outside.
  group "sprout" {
    # The database and the volumes only work with one instance.
    count = 1

    network {
      mode = "bridge"
      # The web frontend forwards /api to this name. All tasks here share one address, so it finds the API.
      hostname = "api"

      port "http" {
        static = var.port
        to     = 80
      }
    }

    # Each volume takes one writer, so two instances can never use the same files.
    volume "db" {
      type            = "host"
      source          = "sprout-db"
      access_mode     = "single-node-single-writer"
      attachment_mode = "file-system"
    }

    volume "attachments" {
      type            = "host"
      source          = "sprout-attachments"
      access_mode     = "single-node-single-writer"
      attachment_mode = "file-system"
    }

    # On start the API waits for the database and applies migrations before it listens, so allow it time.
    update {
      healthy_deadline  = "5m"
      progress_deadline = "15m"
    }

    service {
      name     = "sprout"
      port     = "http"
      provider = "nomad"

      # Goes through the web frontend to the API, so it covers both.
      check {
        type     = "http"
        path     = "/api/health"
        interval = "10s"
        timeout  = "3s"
      }
    }

    task "db" {
      driver = "docker"

      # Starts before the other tasks, and stops after them.
      lifecycle {
        hook    = "prestart"
        sidecar = true
      }

      config {
        image = "docker.io/library/postgres:17-alpine"
      }

      # Makes PostgreSQL disconnect the API and shut down cleanly, rather than wait for it to leave.
      kill_signal  = "SIGINT"
      kill_timeout = "30s"

      env {
        POSTGRES_USER = "sprout"
        POSTGRES_DB   = "sprout"
        # A subdirectory, because the volume's root may contain lost+found.
        PGDATA = "/var/lib/postgresql/data/pgdata"
        # The API connects over 127.0.0.1, which the image would otherwise trust without a password.
        # Only read when the database is created.
        POSTGRES_INITDB_ARGS = "--auth-host=scram-sha-256"
      }

      template {
        destination = "${NOMAD_SECRETS_DIR}/db.env"
        env         = true
        data        = <<-EOT
          {{ with nomadVar "nomad/jobs/sprout" }}
          POSTGRES_PASSWORD={{ .POSTGRES_PASSWORD.Value | toJSON }}
          {{ end }}
        EOT
      }

      volume_mount {
        volume      = "db"
        destination = "/var/lib/postgresql/data"
      }

      resources {
        cpu    = 200
        memory = 512
      }
    }

    task "api" {
      driver = "docker"

      config {
        image = "${var.api_image}:${var.image_tag}"
      }

      env {
        PORT       = "3000"
        PUBLIC_URL = var.public_url
      }

      # Passes on every setting in the variable that starts with SPROUT_, such as SPROUT_SECRET_KEY.
      # See docs/deployment.md for what there is.
      template {
        destination = "${NOMAD_SECRETS_DIR}/api.env"
        env         = true
        data        = <<-EOT
          {{ with nomadVar "nomad/jobs/sprout" }}
          DATABASE_URL="postgres://sprout:{{ .POSTGRES_PASSWORD.Value | urlquery }}@127.0.0.1:5432/sprout"
          {{ range .Tuples }}{{ if .K | regexMatch "^SPROUT_" }}
          {{ .K }}={{ .V | toJSON }}
          {{ end }}{{ end }}
          {{ end }}
        EOT
      }

      volume_mount {
        volume      = "attachments"
        destination = "/data"
      }

      resources {
        cpu    = 200
        memory = 512
      }
    }

    task "web" {
      driver = "docker"

      config {
        image = "${var.web_image}:${var.image_tag}"
      }

      # Lets browsers send attachments to the bucket, if there is one.
      template {
        destination = "${NOMAD_SECRETS_DIR}/web.env"
        env         = true
        data        = <<-EOT
          {{ with nomadVar "nomad/jobs/sprout" }}{{ range .Tuples }}{{ if eq .K "SPROUT_S3_URL" }}
          SPROUT_S3_URL={{ .V | toJSON }}
          {{ end }}{{ end }}{{ end }}
        EOT
      }

      resources {
        cpu    = 100
        memory = 128
      }
    }
  }
}
