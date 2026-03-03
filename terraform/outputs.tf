output "gke_cluster_name" {
  value = google_container_cluster.primary.name
}

output "gke_cluster_endpoint" {
  value     = google_container_cluster.primary.endpoint
  sensitive = true
}

output "database_connection_name" {
  value = google_sql_database_instance.control_plane.connection_name
}

output "database_ip" {
  value     = google_sql_database_instance.control_plane.private_ip_address
  sensitive = true
}

output "database_password" {
  value     = random_password.db_password.result
  sensitive = true
}

output "control_plane_sa_email" {
  value = google_service_account.control_plane.email
}

output "vpc_name" {
  value = google_compute_network.vpc.name
}
