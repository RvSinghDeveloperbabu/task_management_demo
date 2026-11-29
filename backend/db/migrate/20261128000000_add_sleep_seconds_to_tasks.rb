class AddSleepSecondsToTasks < ActiveRecord::Migration[7.1]
  def change
    add_column :tasks, :sleep_seconds, :integer, null: false, default: 5
  end
end
