class Task < ApplicationRecord
  STATUSES = %w[pending processing done].freeze
  MAX_SLEEP_SECONDS = 3600

  validates :title, presence: true, length: { maximum: 200 }
  validates :status, inclusion: { in: STATUSES }
  validates :sleep_seconds, numericality: {
    only_integer: true,
    greater_than_or_equal_to: 0,
    less_than_or_equal_to: MAX_SLEEP_SECONDS
  }

  def done?
    status == "done"
  end
end
