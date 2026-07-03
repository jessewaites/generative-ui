ENV["RAILS_ENV"] ||= "test"
ENV["FAL_API"] ||= "test-key" # controller prefers ENV over credentials, so tests inject here
require_relative "../config/environment"
require "rails/test_help"
require "webmock/minitest"

module ActiveSupport
  class TestCase
    parallelize(workers: 1)
  end
end
