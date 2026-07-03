require "net/http"

class FalController < ApplicationController
  skip_forgery_protection

  ALLOWED_HOST = /\A([a-z0-9-]+\.)*fal\.(ai|run)\z/i

  def proxy
    target = request.headers["x-fal-target-url"].to_s
    return head(:bad_request) if target.blank?

    uri = URI.parse(target)
    return head(:forbidden) unless uri.is_a?(URI::HTTPS) && uri.host&.match?(ALLOWED_HOST)

    upstream = forward(uri)
    render body: upstream.body,
           status: upstream.code.to_i,
           content_type: upstream.content_type || "application/json"
  rescue URI::InvalidURIError
    head :bad_request
  end

  private

  def forward(uri)
    klass = Net::HTTP.const_get(request.request_method.capitalize)
    req = klass.new(uri)
    req["Authorization"] = "Key #{fal_key}"
    req["Content-Type"]  = request.content_type if request.content_type.present?
    req["Accept"]        = request.headers["Accept"].presence || "application/json"
    req.body = request.raw_post if request.raw_post.present?

    Net::HTTP.start(uri.host, uri.port, use_ssl: true) { |http| http.request(req) }
  end

  def fal_key
    ENV["FAL_API"].presence || Rails.application.credentials.FAL_API
  end
end
