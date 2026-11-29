require_relative "boot"

require "rails"
require "active_record/railtie"
require "action_controller/railtie"

Bundler.require(*Rails.groups)

module TaskApp
  class Application < Rails::Application
    config.load_defaults 7.1
    config.api_only = true
    config.time_zone = "UTC"

    # The Sidekiq web UI (/sidekiq) needs a cookie session, which API-only apps
    # do not include by default.
    config.session_store :cookie_store, key: "_task_app_session", same_site: :strict
    config.middleware.use ActionDispatch::Cookies
    config.middleware.use config.session_store, config.session_options
  end
end
