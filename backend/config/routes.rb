require "sidekiq/web"

Rails.application.routes.draw do
  # Sidekiq web UI. Mounted only when both credentials are set, so it is never
  # reachable without a password.
  if ENV["SIDEKIQ_USERNAME"].present? && ENV["SIDEKIQ_PASSWORD"].present?
    Sidekiq::Web.use Rack::Auth::Basic, "Sidekiq" do |username, password|
      # "&" (not "&&") so both comparisons always run (constant-time check).
      ActiveSupport::SecurityUtils.secure_compare(username, ENV["SIDEKIQ_USERNAME"]) &
        ActiveSupport::SecurityUtils.secure_compare(password, ENV["SIDEKIQ_PASSWORD"])
    end
    mount Sidekiq::Web => "/sidekiq"
  end

  # Kubernetes probes
  get "/health", to: "health#live"    # liveness: process is up
  get "/ready",  to: "health#ready"   # readiness: Postgres + Redis reachable

  scope "/api" do
    get "/info", to: "info#show"
    resources :tasks, only: %i[index create destroy]
  end
end
