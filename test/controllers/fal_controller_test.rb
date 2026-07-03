require "test_helper"

class FalControllerTest < ActionDispatch::IntegrationTest
  test "forwards POST to an allowlisted fal host with the auth header injected" do
    stubbed = stub_request(:post, "https://rest.alpha.fal.ai/tokens/")
      .with(
        body: '{"allowed_apps":["fal-ai/flux-2/klein/realtime"]}',
        headers: { "Authorization" => "Key test-key" }
      )
      .to_return(status: 200, body: '{"token":"abc"}',
                 headers: { "Content-Type" => "application/json" })

    post "/fal/proxy",
      params: '{"allowed_apps":["fal-ai/flux-2/klein/realtime"]}',
      headers: {
        "x-fal-target-url" => "https://rest.alpha.fal.ai/tokens/",
        "Content-Type" => "application/json"
      }

    assert_response :success
    assert_equal '{"token":"abc"}', response.body
    assert_requested stubbed
  end

  test "rejects a non-allowlisted target host" do
    post "/fal/proxy",
      headers: { "x-fal-target-url" => "https://evil.example.com/steal" }
    assert_response :forbidden
  end

  test "rejects a missing target url" do
    post "/fal/proxy"
    assert_response :bad_request
  end
end
